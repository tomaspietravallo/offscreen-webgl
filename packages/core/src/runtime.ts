/**
 * Hands out one `Session` per canvas. A session is a thin proxy exposing the renderer's methods, each
 * returning a promise of its Result. Behind it, the engine runs either in-process (`main-thread`) or
 * in a Web Worker (`worker`); `auto` prefers the worker and falls back to the main thread.
 */
import type { Backend, Notify } from './backends/backend';
import { parseRecordOptions, parseSnapshotOptions, type RecordOptions, type RecordProgress, type SnapshotOptions } from './capture/options';
import { mainThreadBackend } from './backends/main-thread';
import { workerBackend } from './backends/worker';
import type { EngineEvent, EngineInit } from './engine';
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
	/** The current frame as an image. */
	snapshot(options?: SnapshotOptions): Promise<Result<Blob, OffscreenWebGLError>>;
	/** Encodes the output into a WebM or MP4 file, with WebCodecs, wherever the renderer runs. */
	record(options: RecordOptions): Promise<Result<Blob, OffscreenWebGLError>>;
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

/** A throwing progress callback must not break the recording or the worker's reply loop. */
const guard = (onProgress: (progress: RecordProgress) => void) => (progress: RecordProgress) => {
	try {
		onProgress(progress);
	} catch (cause) {
		console.error('[OffscreenWebGL]', cause);
	}
};

export function createRuntime({ mode = 'auto', createWorker }: RuntimeOptions = {}): Runtime {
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
		const worker = mode === 'main-thread' ? null : workerBackend(notify, createWorker);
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
			snapshot: (options?: SnapshotOptions) => {
				if (!alive) return destroyed();
				const parsed = parseSnapshotOptions(options);
				return isErr(parsed) ? Promise.resolve(parsed) : via.snapshot(proxyId, parsed.value);
			},
			record: (options: RecordOptions) => {
				if (!alive) return destroyed();
				const parsed = parseRecordOptions(options);
				if (isErr(parsed)) return Promise.resolve(parsed);
				const { signal, onProgress } = options;
				if (signal?.aborted) return Promise.resolve(err(new OffscreenWebGLError('aborted', 'Recording was aborted')));
				return via.record(proxyId, parsed.value, { signal, onProgress: onProgress && guard(onProgress) });
			},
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
