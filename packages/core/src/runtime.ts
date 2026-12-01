/**
 * Hands out one `Session` per canvas. A session is a thin proxy exposing the renderer's methods, each
 * returning a promise of its Result. Behind it, the engine runs either in-process (`main-thread`) or
 * in a Web Worker (`worker`); `auto` prefers the worker and falls back to the main thread.
 */
import { createEngine, type EngineEvent, type EngineInit } from './engine';
import { OffscreenWebGLError } from './errors';
import { createFrameScheduler, type FrameScheduler } from './frame-scheduler';
import type { Command, Reply } from './protocol';
import { isRemoteMethod, type RemoteMethod, type RunOnWorkerContextFn, type WebGLManager } from './renderer/renderer';
import { err, isErr, ok, tryCatch, unit, type Result } from './fx/result';
import WebWorker from './worker/webgl.worker?worker&inline';

export type RuntimeMode = 'auto' | 'worker' | 'main-thread';

export type SessionEvent = EngineEvent;

export type SessionMethods = {
	[M in RemoteMethod]: (...args: Parameters<WebGLManager[M]>) => Promise<Awaited<ReturnType<WebGLManager[M]>>>;
};

/** Promises never reject: failures resolve to `Err`. Calls made in the same task run in order. */
export interface Session extends SessionMethods {
	readonly id: string;
	runOnContext<T>(key: string, fn: RunOnWorkerContextFn<T>, onEachFrame?: boolean): Promise<Result<Awaited<T>, OffscreenWebGLError>>;
	/** Frame-loop errors and context loss/restoration. Errors nobody listens to are logged. */
	subscribe(listener: (event: SessionEvent) => void): () => void;
}

export interface Runtime {
	readonly mode: Exclude<RuntimeMode, 'auto'> | null;
	prewarm(): Result<void, OffscreenWebGLError>;
	connect(canvas: HTMLCanvasElement): Result<Session, OffscreenWebGLError>;
	readonly scheduler: FrameScheduler;
}

export interface RuntimeOptions {
	mode?: RuntimeMode;
	createWorker?: () => Worker;
}

type Outcome = Promise<Result<unknown, OffscreenWebGLError>>;

interface Backend {
	readonly mode: Exclude<RuntimeMode, 'auto'>;
	init(init: EngineInit): Result<void, OffscreenWebGLError>;
	call(proxyId: string, method: string, args: unknown[]): Outcome;
	run(proxyId: string, key: string, source: string, onEachFrame: boolean): Outcome;
	release(canvasId: string): void;
}

type Notify = (proxyId: string | null, event: SessionEvent) => void;

export const supportsWorkerRendering = (): boolean =>
	typeof Worker !== 'undefined' &&
	typeof OffscreenCanvas !== 'undefined' &&
	typeof HTMLCanvasElement !== 'undefined' &&
	typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function';

function mainThreadBackend(notify: Notify): Result<Backend, OffscreenWebGLError> {
	if (typeof document === 'undefined') return err(new OffscreenWebGLError('unsupported', 'Rendering requires a DOM'));
	const engine = createEngine({ onEvent: notify });
	return ok({ mode: 'main-thread', ...engine, init: (init) => (engine.init(init), unit) });
}

const carriesSharedMemory = (args: unknown[]) =>
	typeof SharedArrayBuffer === 'function' &&
	args.some((arg) => !!arg && typeof arg === 'object' && (arg as { buffer?: unknown }).buffer instanceof SharedArrayBuffer);

function workerBackend(createWorker: () => Worker, notify: Notify): Result<Backend, OffscreenWebGLError> {
	if (!supportsWorkerRendering())
		return err(new OffscreenWebGLError('unsupported', 'Web Workers with OffscreenCanvas are not supported'));
	return tryCatch(() => {
		const worker = createWorker();
		const pending = new Map<string, (result: Result<unknown, OffscreenWebGLError>) => void>();
		let queue: Extract<Command, { id: string }>[] = [];
		let failure: OffscreenWebGLError | null = null;
		let counter = 0;

		const settle = (id: string, result: Result<unknown, OffscreenWebGLError>) => {
			pending.get(id)?.(result);
			pending.delete(id);
		};

		const onReply = (reply: Reply): void => {
			if (reply.type === 'BATCH') reply.replies.forEach(onReply);
			else if (reply.type === 'RESPONSE') settle(reply.id, ok(reply.result));
			else if (reply.type === 'ERROR') settle(reply.id, err(OffscreenWebGLError.from(reply.error)));
			else
				notify(
					reply.proxyId,
					reply.event.type === 'error' ? { type: 'error', error: OffscreenWebGLError.from(reply.event.error) } : reply.event
				);
		};

		worker.onmessage = (event: MessageEvent<Reply>) => onReply(event.data);
		worker.onerror = (event) => {
			const error = new OffscreenWebGLError('worker', event.message || 'WebGL worker failed', event.error);
			failure = error;
			pending.forEach((_, id) => settle(id, err(error)));
			notify(null, { type: 'error', error });
		};

		const post = (message: Command) => {
			try {
				worker.postMessage(message);
			} catch (cause) {
				if ('id' in message) settle(message.id, err(OffscreenWebGLError.from(cause)));
			}
		};

		// If a batch cannot be cloned, resend its calls one by one so only the offending call fails.
		const flush = () => {
			const messages = queue;
			queue = [];
			if (messages.length > 1) {
				try {
					return worker.postMessage({ type: 'BATCH', messages } satisfies Command);
				} catch {
					// Retried individually below.
				}
			}
			messages.forEach(post);
		};

		const request = (command: Extract<Command, { id: string }>): Outcome =>
			new Promise((resolve) => {
				if (failure) return resolve(err(failure));
				pending.set(command.id, resolve);
				// Shared memory can be dropped silently (`messageerror`), so it travels alone.
				if (command.type === 'CALL_METHOD' && carriesSharedMemory(command.args)) return (flush(), post(command));
				queue.push(command);
				if (queue.length === 1) queueMicrotask(flush);
			});

		return {
			mode: 'worker' as const,
			init: (init: EngineInit) =>
				tryCatch(() => {
					flush();
					const output = init.output as OffscreenCanvas | undefined;
					worker.postMessage({ type: 'INIT', ...init, output } satisfies Command, output ? [output] : []);
				}, OffscreenWebGLError.as('worker')),
			call: (proxyId: string, method: string, args: unknown[]) =>
				request({ type: 'CALL_METHOD', proxyId, id: `${++counter}`, method, args }),
			run: (proxyId: string, key: string, fn: string, onEachFrame: boolean) =>
				request({ type: 'EVAL_FN', proxyId, id: `${++counter}`, key, fn, onEachFrame }),
			release: (canvasId: string) => post({ type: 'RELEASE', canvasId }),
		};
	}, OffscreenWebGLError.as('worker'));
}

const destroyed = () => Promise.resolve(err(new OffscreenWebGLError('invalid-state', 'Session was destroyed')));

export function createRuntime({ mode = 'auto', createWorker = () => new WebWorker() }: RuntimeOptions = {}): Runtime {
	const scheduler = createFrameScheduler();
	const sessions = new Map<string, (event: SessionEvent) => void>();
	const canvasIds = new WeakMap<HTMLCanvasElement, string>();
	let backend: Backend | null = null;
	let counter = 0;

	const notify: Notify = (proxyId, event) => {
		if (proxyId === null) return sessions.forEach((listener) => listener(event));
		const listener = sessions.get(proxyId);
		if (listener) listener(event);
		else if (event.type === 'error') console.error('[OffscreenWebGL]', event.error);
	};

	const released = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry<string>((id) => backend?.release(id)) : null;

	const start = (): Result<Backend, OffscreenWebGLError> => {
		if (backend) return ok(backend);
		const worker = mode === 'main-thread' ? null : workerBackend(createWorker, notify);
		const result = worker && (mode === 'worker' || !isErr(worker)) ? worker : mainThreadBackend(notify);
		if (!isErr(result)) backend = result.value;
		return result;
	};

	const connect = (canvas: HTMLCanvasElement): Result<Session, OffscreenWebGLError> => {
		const started = start();
		if (isErr(started)) return started;
		const via = started.value;

		// The worker takes control of a canvas once; on the main thread the engine draws into it directly.
		let canvasId = canvasIds.get(canvas);
		let output: EngineInit['output'];
		if (!canvasId) {
			const target = tryCatch(
				() => (via.mode === 'worker' ? canvas.transferControlToOffscreen() : canvas),
				OffscreenWebGLError.as('unsupported')
			);
			if (isErr(target)) return target;
			output = target.value;
			canvasIds.set(canvas, (canvasId = `canvas-${++counter}`));
			released?.register(canvas, canvasId);
		}

		const proxyId = `session-${++counter}`;
		const initialized = via.init({ proxyId, canvasId, output, width: canvas.width, height: canvas.height });
		if (isErr(initialized)) return initialized;

		const listeners = new Set<(event: SessionEvent) => void>();
		let alive = true;
		sessions.set(proxyId, (event) => {
			if (listeners.size) listeners.forEach((listener) => listener(event));
			else if (event.type === 'error') console.error('[OffscreenWebGL]', event.error);
		});

		const base = {
			id: proxyId,
			runOnContext: (key: string, fn: RunOnWorkerContextFn, onEachFrame = false) =>
				alive ? via.run(proxyId, key, fn.toString(), onEachFrame) : destroyed(),
			subscribe: (listener: (event: SessionEvent) => void) => (listeners.add(listener), () => void listeners.delete(listener)),
			destroy: () => {
				if (!alive) return Promise.resolve(unit);
				alive = false;
				sessions.delete(proxyId);
				listeners.clear();
				return via.call(proxyId, 'destroy', []);
			},
		};

		const session = new Proxy(base, {
			get: (target, prop) =>
				prop in target
					? target[prop as keyof typeof target]
					: typeof prop === 'string' && isRemoteMethod(prop)
						? (...args: unknown[]) => (alive ? via.call(proxyId, prop, args) : destroyed())
						: undefined,
		});
		return ok(session as unknown as Session);
	};

	return Object.freeze({
		get mode() {
			return backend?.mode ?? null;
		},
		prewarm: () => {
			const result = start();
			return isErr(result) ? result : unit;
		},
		connect,
		scheduler,
	});
}

let defaultRuntime: Runtime | null = null;

export const getDefaultRuntime = (): Runtime => (defaultRuntime ??= createRuntime());
