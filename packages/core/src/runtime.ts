/**
 * The runtime is the main-thread entry point to rendering. It hands out one `Session` per canvas and
 * hides where rendering actually happens behind a transport:
 *
 * - `worker`: commands are posted to a Web Worker that owns the shared WebGL context.
 * - `main-thread`: the very same host runs in-process, for environments without Worker or
 *   OffscreenCanvas support, or when asked for explicitly.
 *
 * `auto` (the default) picks the worker when it is supported and falls back to the main thread.
 * Sessions behave identically either way. All state lives in the closure; `getDefaultRuntime()`
 * memoises the runtime elements use unless they are given another.
 */
import { OffscreenWebGLError } from './errors';
import { createFrameScheduler, type FrameScheduler } from './frame-scheduler';
import type { Command, Reply } from './protocol';
import type { RemoteMethod, RunOnWorkerContextFn, WebGLManager } from './renderer/renderer';
import { createWorkerHost } from './worker/host';
import { err, isErr, ok, tryCatch, unit, type Result } from './fx/result';
import WebWorker from './worker/webgl.worker?worker&inline';

export type RuntimeMode = 'auto' | 'worker' | 'main-thread';

export type SessionEvent = { type: 'error'; error: OffscreenWebGLError } | { type: 'context-restored' };

type Args<M extends RemoteMethod> = Parameters<WebGLManager[M]>;

/** A handle to one renderer. Requests never reject: failures resolve to `Err`. */
export interface Session {
	readonly id: string;
	/** Fire-and-forget. Calls are batched per microtask; failures arrive as `error` events. */
	call<M extends RemoteMethod>(method: M, ...args: Args<M>): void;
	/** Resolves once the renderer has run the method. */
	request<M extends RemoteMethod>(method: M, ...args: Args<M>): Promise<Result<void, OffscreenWebGLError>>;
	/** Runs a serialised function next to the renderer. Per-frame functions replace earlier ones with the same key. */
	run(key: string, fn: RunOnWorkerContextFn, onEachFrame?: boolean): void;
	runAsync<T>(key: string, fn: RunOnWorkerContextFn<T>, onEachFrame?: boolean): Promise<Result<Awaited<T>, OffscreenWebGLError>>;
	/** Listens for asynchronous errors and context restoration. Errors nobody listens to are logged. */
	subscribe(listener: (event: SessionEvent) => void): () => void;
	/** Releases the renderer. Safe to call more than once. */
	destroy(): Promise<Result<void, OffscreenWebGLError>>;
}

export interface Runtime {
	/** Where rendering happens. `null` until the transport has been started. */
	readonly mode: Exclude<RuntimeMode, 'auto'> | null;
	/** Starts the transport ahead of time so the first canvas renders sooner. */
	prewarm(): Result<void, OffscreenWebGLError>;
	connect(canvas: HTMLCanvasElement): Result<Session, OffscreenWebGLError>;
	/** Main-thread frame scheduler shared by everything using this runtime. */
	readonly scheduler: FrameScheduler;
}

export interface RuntimeOptions {
	mode?: RuntimeMode;
	createWorker?: () => Worker;
}

/** Moves commands to wherever the renderers live. `post` may throw, e.g. a `DataCloneError`. */
interface Transport {
	readonly mode: Exclude<RuntimeMode, 'auto'>;
	post(command: Command, transfer?: Transferable[]): void;
	/** Whether canvases are transferred to the renderer (worker) or drawn into directly (main thread). */
	readonly transfersCanvas: boolean;
}

interface TransportHandlers {
	onReply: (reply: Reply) => void;
	onFailure: (error: OffscreenWebGLError) => void;
}

export const supportsWorkerRendering = (): boolean =>
	typeof Worker !== 'undefined' &&
	typeof OffscreenCanvas !== 'undefined' &&
	typeof HTMLCanvasElement !== 'undefined' &&
	typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function';

function workerTransport(createWorker: () => Worker, { onReply, onFailure }: TransportHandlers): Result<Transport, OffscreenWebGLError> {
	if (!supportsWorkerRendering())
		return err(new OffscreenWebGLError('unsupported', 'Web Workers with OffscreenCanvas are not supported'));
	return tryCatch(() => {
		const worker = createWorker();
		worker.onmessage = (event: MessageEvent<Reply>) => onReply(event.data);
		worker.onerror = (event) => onFailure(new OffscreenWebGLError('worker', event.message || 'WebGL worker failed', event.error));
		return {
			mode: 'worker' as const,
			transfersCanvas: true,
			// An empty transfer list is measurably slower than none.
			post: (command, transfer) => (transfer?.length ? worker.postMessage(command, transfer) : worker.postMessage(command)),
		};
	}, OffscreenWebGLError.as('worker'));
}

function mainThreadTransport({ onReply }: TransportHandlers): Result<Transport, OffscreenWebGLError> {
	if (typeof document === 'undefined') return err(new OffscreenWebGLError('unsupported', 'Rendering requires a DOM'));
	const host = createWorkerHost({
		// Replies are delivered asynchronously, like worker messages, so both modes have the same timing semantics.
		post: (reply) => queueMicrotask(() => onReply(reply)),
		createCanvas: () => (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas')),
	});
	return ok({ mode: 'main-thread', transfersCanvas: false, post: (command) => host.dispatch(command) });
}

const destroyedError = () => err(new OffscreenWebGLError('invalid-state', 'Session was destroyed'));

export function createRuntime({ mode = 'auto', createWorker = () => new WebWorker() }: RuntimeOptions = {}): Runtime {
	const scheduler = createFrameScheduler();
	const sessions = new Map<string, (event: SessionEvent) => void>();
	const pending = new Map<string, (result: Result<unknown, OffscreenWebGLError>) => void>();
	const canvasIds = new WeakMap<HTMLCanvasElement, string>();
	let transport: Transport | null = null;
	let failure: OffscreenWebGLError | null = null;
	let queue: Command[] = [];
	let counter = 0;
	const nextId = (prefix: string) => `${prefix}-${++counter}`;

	const released =
		typeof FinalizationRegistry === 'function'
			? new FinalizationRegistry<string>((canvasId) => transport?.post({ type: 'RELEASE', canvasId }))
			: null;

	const settle = (id: string, result: Result<unknown, OffscreenWebGLError>) => {
		const resolve = pending.get(id);
		pending.delete(id);
		resolve?.(result);
		return !!resolve;
	};

	const notify = (proxyId: string | undefined, event: SessionEvent) => {
		const listener = proxyId ? sessions.get(proxyId) : undefined;
		if (listener) listener(event);
		else if (event.type === 'error') console.error('[OffscreenWebGL]', event.error);
	};

	const handlers: TransportHandlers = {
		onReply(reply) {
			switch (reply.type) {
				case 'RESPONSE':
					settle(reply.id, ok(reply.result));
					return;
				case 'ERROR': {
					const error = OffscreenWebGLError.from(reply.error);
					if (!reply.id || !settle(reply.id, err(error))) notify(reply.proxyId, { type: 'error', error });
					return;
				}
				case 'CONTEXT':
					return notify(
						reply.proxyId,
						reply.lost
							? { type: 'error', error: new OffscreenWebGLError('context-lost', 'The WebGL context was lost') }
							: { type: 'context-restored' }
					);
			}
		},
		onFailure(error) {
			failure = error;
			Array.from(pending.keys()).forEach((id) => settle(id, err(error)));
			sessions.forEach((listener) => listener({ type: 'error', error }));
		},
	};

	const start = (): Result<Transport, OffscreenWebGLError> => {
		if (transport) return ok(transport);
		const result =
			mode === 'main-thread'
				? mainThreadTransport(handlers)
				: mode === 'worker'
					? workerTransport(createWorker, handlers)
					: ((worker) => (isErr(worker) ? mainThreadTransport(handlers) : worker))(workerTransport(createWorker, handlers));
		if (!isErr(result)) transport = result.value;
		return result;
	};

	const flush = () => {
		if (!queue.length) return;
		const messages = queue;
		queue = [];
		transport?.post(messages.length === 1 ? messages[0] : { type: 'BATCH', messages });
	};

	const enqueue = (command: Command) => {
		queue.push(command);
		if (queue.length === 1) queueMicrotask(flush);
	};

	/** Posts right away (after anything already queued, to keep ordering) and waits for the reply. */
	const request = <T>(command: Command & { id: string }): Promise<Result<T, OffscreenWebGLError>> =>
		new Promise((resolve) => {
			if (failure) return resolve(err(failure));
			if (!transport) return resolve(err(new OffscreenWebGLError('worker', 'Renderer is unavailable')));
			pending.set(command.id, resolve as (result: Result<unknown, OffscreenWebGLError>) => void);
			try {
				flush();
				transport.post(command);
			} catch (cause) {
				pending.delete(command.id);
				resolve(err(OffscreenWebGLError.from(cause)));
			}
		});

	/** Worker mode transfers control of the canvas once; main-thread mode draws into it directly. */
	const output = (
		via: Transport,
		canvas: HTMLCanvasElement
	): Result<{ canvasId: string; output?: OffscreenCanvas | HTMLCanvasElement }, OffscreenWebGLError> => {
		const known = canvasIds.get(canvas);
		if (known) return ok({ canvasId: known });
		return tryCatch(() => {
			const target = via.transfersCanvas ? canvas.transferControlToOffscreen() : canvas;
			const canvasId = nextId('canvas');
			canvasIds.set(canvas, canvasId);
			released?.register(canvas, canvasId);
			return { canvasId, output: target };
		}, OffscreenWebGLError.as('unsupported'));
	};

	const connect = (canvas: HTMLCanvasElement): Result<Session, OffscreenWebGLError> => {
		const started = start();
		if (isErr(started)) return started;
		const via = started.value;
		const target = output(via, canvas);
		if (isErr(target)) return target;

		const proxyId = nextId('session');
		const listeners = new Set<(event: SessionEvent) => void>();
		let destroyed = false;

		const posted = tryCatch(() => {
			flush();
			const command: Command = { type: 'INIT', width: canvas.width, height: canvas.height, proxyId, ...target.value };
			via.post(command, via.transfersCanvas && target.value.output ? [target.value.output as OffscreenCanvas] : []);
		}, OffscreenWebGLError.as('worker'));
		if (isErr(posted)) return posted;

		sessions.set(proxyId, (event) => {
			if (listeners.size) listeners.forEach((listener) => listener(event));
			else if (event.type === 'error') console.error('[OffscreenWebGL]', event.error);
		});

		return ok(
			Object.freeze<Session>({
				id: proxyId,
				call: (method, ...args) => void (destroyed || enqueue({ type: 'CALL_METHOD', proxyId, method, args })),
				request: (method, ...args) =>
					destroyed
						? Promise.resolve(destroyedError())
						: request({ type: 'CALL_METHOD', proxyId, method, args, id: nextId('request'), async: true }),
				run: (key, fn, onEachFrame = false) =>
					void (destroyed || enqueue({ type: 'EVAL_FN', proxyId, key, fn: fn.toString(), onEachFrame })),
				runAsync: (key, fn, onEachFrame = false) =>
					destroyed
						? Promise.resolve(destroyedError())
						: request({ type: 'EVAL_FN', proxyId, key, fn: fn.toString(), onEachFrame, id: nextId('request'), async: true }),
				subscribe(listener) {
					listeners.add(listener);
					return () => void listeners.delete(listener);
				},
				destroy() {
					if (destroyed) return Promise.resolve(unit);
					destroyed = true;
					sessions.delete(proxyId);
					listeners.clear();
					return request({ type: 'CALL_METHOD', proxyId, method: 'destroy', args: [], id: nextId('request'), async: true });
				},
			})
		);
	};

	return Object.freeze({
		get mode() {
			return transport?.mode ?? null;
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

/** The runtime shared by every element that is not given one explicitly. Created on first use. */
export const getDefaultRuntime = (): Runtime => (defaultRuntime ??= createRuntime());
