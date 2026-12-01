/**
 * Owns the renderers that share one WebGL context: runs each session's calls in order, presents
 * painted frames into the session's canvas, and handles context loss. Main-thread sessions call it
 * directly; in worker mode the worker host feeds it messages.
 */
import { recordOffline, recordRealtime, snapshot, type RecordHooks } from './capture/capture';
import { supportsRecording, type FrameSource } from './capture/encoder';
import type { RecordSettings, SnapshotOptions } from './capture/options';
import { OffscreenWebGLError } from './errors';
import { createFrameScheduler } from './frame-scheduler';
import { createRenderer, isRemoteMethod, type Renderer, type RunOnWorkerContextFn } from './renderer/renderer';
import { createSurface, type SurfaceCanvas } from './renderer/surface';
import { err, isErr, isResult, ok, type Result } from './fx/result';

export type EngineEvent = { type: 'error'; error: OffscreenWebGLError } | { type: 'context-restored' };

export interface EngineInit {
	proxyId: string;
	canvasId: string;
	output?: OffscreenCanvas | HTMLCanvasElement;
	width: number;
	height: number;
}

type Outcome = Promise<Result<unknown, OffscreenWebGLError>>;
type Captured = Promise<Result<Blob, OffscreenWebGLError>>;

export interface Engine {
	init(init: EngineInit): void;
	call(proxyId: string, method: string, args: readonly unknown[]): Outcome;
	run(proxyId: string, key: string, source: string, onEachFrame: boolean): Outcome;
	release(canvasId: string): void;
	snapshot(proxyId: string, options: SnapshotOptions): Captured;
	record(proxyId: string, settings: RecordSettings, hooks: RecordHooks): Captured;
}

type Output = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function present(output: Output, source: SurfaceCanvas, width: number, height: number): void {
	if (output.canvas.width !== width || output.canvas.height !== height) {
		output.canvas.width = width;
		output.canvas.height = height;
		output.globalCompositeOperation = 'copy';
	}
	// WebGL's origin is bottom-left, so the painted region sits at the bottom of the surface.
	output.drawImage(source, 0, source.height - height, width, height, 0, 0, width, height);
}

// Both modes compile `f_*` callbacks from source, so a callback behaves the same in either.
const compileCallback = (source: string): RunOnWorkerContextFn =>
	// eslint-disable-next-line @typescript-eslint/no-implied-eval
	new Function('manager', 'frame', 'timeElapsed', `return (${source})(manager, frame, timeElapsed);`) as RunOnWorkerContextFn;

const defaultCanvas = (): SurfaceCanvas =>
	typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');

export function createEngine({
	onEvent,
	createCanvas = defaultCanvas,
}: {
	onEvent: (proxyId: string, event: EngineEvent) => void;
	createCanvas?: () => SurfaceCanvas;
}): Engine {
	const scheduler = createFrameScheduler();
	const renderers = new Map<string, Renderer>();
	const failures = new Map<string, OffscreenWebGLError>();
	const queues = new Map<string, Promise<unknown>>();
	const outputs = new Map<string, Output>();
	const owners = new Map<string, string>();
	/** Realtime recordings, called with the output canvas after each present. */
	const taps = new Map<string, (output: FrameSource) => void>();
	const surface = createSurface(createCanvas());

	if (!isErr(surface)) {
		const canvas: EventTarget = surface.value.canvas;
		canvas.addEventListener('webglcontextlost', (event) => {
			event.preventDefault();
			const error = new OffscreenWebGLError('context-lost', 'The WebGL context was lost');
			renderers.forEach((_, proxyId) => onEvent(proxyId, { type: 'error', error }));
		});
		canvas.addEventListener('webglcontextrestored', () =>
			renderers.forEach((renderer, proxyId) => {
				const result = renderer.restoreContext();
				onEvent(proxyId, isErr(result) ? { type: 'error', error: result.error } : { type: 'context-restored' });
			})
		);
	}

	const enqueue = <A>(proxyId: string, task: () => A | Promise<A>): Promise<A> => {
		const queued = (queues.get(proxyId) ?? Promise.resolve()).then(task);
		queues.set(
			proxyId,
			queued.catch(() => undefined)
		);
		return queued;
	};

	const forget = (proxyId: string) => {
		renderers.delete(proxyId);
		owners.delete(proxyId);
		failures.delete(proxyId);
		queues.delete(proxyId);
	};

	const rendererFor = (proxyId: string): Result<Renderer, OffscreenWebGLError> => {
		const renderer = renderers.get(proxyId);
		if (renderer) return ok(renderer);
		return err(failures.get(proxyId) ?? new OffscreenWebGLError('invalid-state', `WebGLManager not initialized for ${proxyId}`));
	};

	const init = (init: EngineInit): Result<Renderer, OffscreenWebGLError> => {
		if (isErr(surface)) return surface;
		if (init.output) {
			const output = (init.output as HTMLCanvasElement).getContext('2d') as Output | null;
			if (!output) return err(new OffscreenWebGLError('unsupported', '2D canvas rendering is not supported'));
			output.globalCompositeOperation = 'copy';
			outputs.set(init.canvasId, output);
		}
		return ok(
			createRenderer(surface.value, {
				width: init.width,
				height: init.height,
				scheduler,
				onPaint: (width, height) => {
					const output = outputs.get(init.canvasId);
					if (!output) return;
					present(output, surface.value.canvas, width, height);
					taps.get(init.proxyId)?.(output.canvas);
				},
				onError: (error) => onEvent(init.proxyId, { type: 'error', error }),
			})
		);
	};

	const invoke = async (proxyId: string, method: string, args: readonly unknown[]): Promise<Result<unknown, OffscreenWebGLError>> => {
		const renderer = rendererFor(proxyId);
		if (method === 'destroy' && isErr(renderer)) return (forget(proxyId), ok(undefined));
		if (isErr(renderer)) return renderer;
		if (!isRemoteMethod(method)) return err(new OffscreenWebGLError('invalid-input', `Method ${method} not found`));

		const fn = Reflect.get(renderer.value, method) as (...args: readonly unknown[]) => unknown;
		const outcome = await Promise.resolve()
			.then(() => fn(...args))
			.then(ok, (cause: unknown) => err(OffscreenWebGLError.from(cause)));
		if (method === 'destroy') forget(proxyId);
		if (isErr(outcome)) return outcome;
		if (isResult(outcome.value))
			return isErr(outcome.value) ? err(OffscreenWebGLError.from(outcome.value.error)) : ok(outcome.value.value);
		return outcome;
	};

	const outputFor = (proxyId: string): Result<Output, OffscreenWebGLError> => {
		const output = outputs.get(owners.get(proxyId) ?? '');
		return output ? ok(output) : err(new OffscreenWebGLError('invalid-state', 'The session has no output canvas'));
	};

	// Frames are presented into a private canvas instead of the visible one, which keeps its last frame.
	const offline = async (proxyId: string, settings: RecordSettings, hooks: RecordHooks) => {
		const renderer = rendererFor(proxyId);
		if (isErr(renderer)) return renderer;
		const canvasId = owners.get(proxyId)!;
		const live = outputs.get(canvasId);
		const frames = new OffscreenCanvas(1, 1).getContext('2d');
		if (!frames) return err(new OffscreenWebGLError('unsupported', '2D canvas rendering is not supported'));
		frames.globalCompositeOperation = 'copy';
		outputs.set(canvasId, frames);
		renderer.value.hold(true);
		try {
			return await recordOffline(renderer.value, frames.canvas, settings, hooks);
		} finally {
			renderer.value.hold(false);
			if (outputs.get(canvasId) === frames) {
				if (live) outputs.set(canvasId, live);
				else outputs.delete(canvasId);
			}
		}
	};

	// Starts in order with the session's calls, but does not hold them back while it records.
	const realtime = async (proxyId: string, settings: RecordSettings, hooks: RecordHooks) => {
		const started = await enqueue(proxyId, () => {
			const output = outputFor(proxyId);
			if (isErr(output)) return { done: Promise.resolve(output) };
			if (taps.has(proxyId)) return { done: Promise.resolve(err(new OffscreenWebGLError('invalid-state', 'Already recording'))) };
			const subscribe = (listener: (output: FrameSource) => void) => {
				taps.set(proxyId, listener);
				return () => void taps.delete(proxyId);
			};
			return { done: recordRealtime(output.value.canvas, subscribe, settings, hooks) };
		});
		return started.done;
	};

	return {
		init: (options) =>
			void enqueue(options.proxyId, () => {
				const renderer = init(options);
				if (isErr(renderer)) return void failures.set(options.proxyId, renderer.error);
				renderers.set(options.proxyId, renderer.value);
				owners.set(options.proxyId, options.canvasId);
			}),
		call: (proxyId, method, args) => enqueue(proxyId, () => invoke(proxyId, method, args)),
		run: (proxyId, key, source, onEachFrame) =>
			enqueue(proxyId, async () => {
				const renderer = rendererFor(proxyId);
				if (isErr(renderer)) return renderer;
				try {
					return ok(await renderer.value.runOnContext(key, compileCallback(source), onEachFrame));
				} catch (cause) {
					return err(new OffscreenWebGLError('callback', `${key} threw`, cause));
				}
			}),
		release: (canvasId) => {
			outputs.delete(canvasId);
			owners.forEach((owner, proxyId) => {
				if (owner === canvasId) void enqueue(proxyId, () => invoke(proxyId, 'destroy', []));
			});
		},
		snapshot: (proxyId, options) =>
			enqueue(proxyId, () => {
				const renderer = rendererFor(proxyId);
				if (isErr(renderer)) return renderer;
				const painted = renderer.value.paintCanvas();
				if (isErr(painted)) return painted;
				const output = outputFor(proxyId);
				return isErr(output) ? output : snapshot(output.value.canvas, options);
			}),
		record: (proxyId, settings, hooks) => {
			if (!supportsRecording())
				return Promise.resolve(err(new OffscreenWebGLError('unsupported', 'Recording requires WebCodecs and OffscreenCanvas')));
			return settings.mode === 'offline'
				? enqueue(proxyId, () => offline(proxyId, settings, hooks))
				: realtime(proxyId, settings, hooks);
		},
	};
}
