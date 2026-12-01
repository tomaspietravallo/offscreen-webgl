/**
 * Hands out one `Session` per canvas. A session is a thin proxy exposing the renderer's methods, each
 * returning a promise of its Result. Behind it, the engine runs either in-process (`main-thread`) or
 * in a Web Worker (`worker`); `auto` prefers the worker and falls back to the main thread.
 */
import type { Backend, Notify } from './backends/backend';
import { mainThreadBackend } from './backends/main-thread';
import { workerBackend } from './backends/worker';
import type { RecordHooks } from './capture/capture';
import type { RecordSettings, SnapshotOptions } from './capture/options';
import type { EngineEvent, EngineInit, LoadCapture } from './engine';
import { OffscreenWebGLError } from './errors';
import { createFrameScheduler, type FrameScheduler } from './frame-scheduler';
import { isRemoteMethod, type RemoteMethod, type RunOnWorkerContextFn, type WebGLManager } from './renderer/renderer';
import { err, isErr, ok, tryCatch, unit, type Result } from './fx/result';

export type RuntimeMode = 'auto' | 'worker' | 'main-thread';

export type SessionEvent = EngineEvent;

export type SessionMethods = {
	[M in RemoteMethod]: (...args: Parameters<WebGLManager[M]>) => Promise<Awaited<ReturnType<WebGLManager[M]>>>;
};

/** Promises never reject: failures resolve to `Err`. Calls made in the same task run in order. */
export interface Session extends SessionMethods {
	readonly id: string;
	runOnContext<T>(key: string, fn: RunOnWorkerContextFn<T>, onEachFrame?: boolean): Promise<Result<Awaited<T>, OffscreenWebGLError>>;
	/** @internal Validated capture calls, made by `@offscreen-webgl/core/capture`. */
	snapshot(options: SnapshotOptions, load: LoadCapture): Promise<Result<Blob, OffscreenWebGLError>>;
	/** @internal */
	record(settings: RecordSettings, hooks: RecordHooks, load: LoadCapture): Promise<Result<Blob, OffscreenWebGLError>>;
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

const destroyed = () => Promise.resolve(err(new OffscreenWebGLError('invalid-state', 'Session was destroyed')));

export function createRuntime({ mode = 'auto', createWorker }: RuntimeOptions = {}): Runtime {
	const scheduler = createFrameScheduler();
	const sessions = new Map<string, (event: SessionEvent) => void>();
	const canvasIds = new WeakMap<HTMLCanvasElement, string>();
	let backend: Backend | null = null;
	/** In `auto` mode, the choice waits until the worker script has loaded or failed to. */
	let choosing: Promise<Result<Backend, OffscreenWebGLError>> | null = null;
	let counter = 0;

	const notify: Notify = (proxyId, event) => {
		if (proxyId === null) return sessions.forEach((listener) => listener(event));
		const listener = sessions.get(proxyId);
		if (listener) listener(event);
		else if (event.type === 'error') console.error('[OffscreenWebGL]', event.error);
	};

	const released = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry<string>((id) => backend?.release(id)) : null;

	const commit = <B extends Backend>(chosen: Result<B, OffscreenWebGLError>) => {
		if (!isErr(chosen)) backend = chosen.value;
		return chosen;
	};

	/** The backend, or a promise of it while `auto` mode waits for the worker to load. */
	const start = (): Result<Backend | Promise<Result<Backend, OffscreenWebGLError>>, OffscreenWebGLError> => {
		if (backend) return ok(backend);
		if (choosing) return ok(choosing);
		if (mode === 'main-thread') return commit(mainThreadBackend(notify));
		const worker = workerBackend(notify, createWorker);
		if (mode === 'worker') return commit(worker);
		if (isErr(worker)) return commit(mainThreadBackend(notify));
		choosing = worker.value.loaded.then((loaded) => {
			if (loaded) return commit(ok(worker.value));
			worker.value.terminate();
			return commit(mainThreadBackend(notify));
		});
		return ok(choosing);
	};

	// The worker takes control of a canvas once; on the main thread the engine draws into it directly.
	const attach = (via: Backend, canvas: HTMLCanvasElement, proxyId: string): Result<void, OffscreenWebGLError> => {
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
		return via.init({ proxyId, canvasId, output, width: canvas.width, height: canvas.height });
	};

	const connect = (canvas: HTMLCanvasElement): Result<Session, OffscreenWebGLError> => {
		const started = start();
		if (isErr(started)) return started;
		const proxyId = `session-${++counter}`;

		// Calls made before the backend is chosen wait for it, in order; later calls go straight through.
		let via: Backend | null = null;
		let waiting: Promise<Result<Backend, OffscreenWebGLError>> | null = null;
		if (started.value instanceof Promise) {
			waiting = started.value.then((chosen) => {
				if (isErr(chosen)) return chosen;
				const attached = attach(chosen.value, canvas, proxyId);
				if (isErr(attached)) return attached;
				return ok((via = chosen.value));
			});
		} else {
			const attached = attach(started.value, canvas, proxyId);
			if (isErr(attached)) return attached;
			via = started.value;
		}
		const send = <A>(run: (via: Backend) => Promise<Result<A, OffscreenWebGLError>>): Promise<Result<A, OffscreenWebGLError>> =>
			via ? run(via) : waiting!.then((chosen) => (isErr(chosen) ? chosen : run(chosen.value)));

		const listeners = new Set<(event: SessionEvent) => void>();
		let alive = true;
		sessions.set(proxyId, (event) => {
			if (listeners.size) listeners.forEach((listener) => listener(event));
			else if (event.type === 'error') console.error('[OffscreenWebGL]', event.error);
		});

		const base = {
			id: proxyId,
			runOnContext: (key: string, fn: RunOnWorkerContextFn, onEachFrame = false) =>
				alive ? send((via) => via.run(proxyId, key, fn.toString(), onEachFrame)) : destroyed(),
			snapshot: (options: SnapshotOptions, load: LoadCapture) =>
				alive ? send((via) => via.snapshot(proxyId, options, load)) : destroyed(),
			record: (settings: RecordSettings, hooks: RecordHooks, load: LoadCapture) =>
				alive ? send((via) => via.record(proxyId, settings, hooks, load)) : destroyed(),
			subscribe: (listener: (event: SessionEvent) => void) => (listeners.add(listener), () => void listeners.delete(listener)),
			destroy: () => {
				if (!alive) return Promise.resolve(unit);
				alive = false;
				sessions.delete(proxyId);
				listeners.clear();
				return send((via) => via.call(proxyId, 'destroy', []));
			},
		};

		const session = new Proxy(base, {
			get: (target, prop) =>
				prop in target
					? target[prop as keyof typeof target]
					: typeof prop === 'string' && isRemoteMethod(prop)
						? (...args: unknown[]) => (alive ? send((via) => via.call(proxyId, prop, args)) : destroyed())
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
