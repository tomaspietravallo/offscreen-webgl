/**
 * Owns the renderers that share one WebGL context: runs each session's calls in order, presents
 * painted frames into the session's canvas, and handles context loss. Main-thread sessions call it
 * directly; in worker mode the worker host feeds it messages.
 */
import type { Capture, CaptureAccess, CaptureModule, RecordHooks } from './capture/capture';
import type { RecordSettings, SnapshotOptions } from './capture/options';
import { OffscreenWebGLError } from './errors';
import { createFrameScheduler } from './frame-scheduler';
import { createRenderer, isRemoteMethod, type Renderer, type RunOnWorkerContextFn } from './renderer/renderer';
import { createSurface, type SurfaceCanvas } from './renderer/surface';
import { err, fromPromise, isErr, isResult, ok, unit, type Result } from './fx/result';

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
/** Loads the capture module. Each side passes its own, so only apps that capture ever load it. */
export type LoadCapture = () => Promise<CaptureModule>;

export interface Engine {
	init(init: EngineInit): void;
	call(proxyId: string, method: string, args: readonly unknown[]): Outcome;
	run(proxyId: string, key: string, source: string, onEachFrame: boolean): Outcome;
	release(canvasId: string): void;
	snapshot(proxyId: string, options: SnapshotOptions, load: LoadCapture): Captured;
	record(proxyId: string, settings: RecordSettings, hooks: RecordHooks, load: LoadCapture): Captured;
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
	const taps = new Map<string, (output: Output['canvas']) => void>();
	let capture: Promise<Result<Capture, OffscreenWebGLError>> | null = null;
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

	// ── Capture ──

	const outputFor = (proxyId: string): Result<Output, OffscreenWebGLError> => {
		const output = outputs.get(owners.get(proxyId) ?? '');
		return output ? ok(output) : err(new OffscreenWebGLError('invalid-state', 'The session has no output canvas'));
	};

	const access: CaptureAccess = {
		hold: (proxyId, held) => {
			const renderer = rendererFor(proxyId);
			return isErr(renderer) ? renderer : (renderer.value.hold(held), unit);
		},
		renderFrame: async (proxyId, frame, timeElapsed) => {
			const renderer = rendererFor(proxyId);
			return isErr(renderer) ? renderer : renderer.value.renderFrame(frame, timeElapsed);
		},
		paint: (proxyId) => {
			const renderer = rendererFor(proxyId);
			return isErr(renderer) ? renderer : renderer.value.paintCanvas();
		},
		output: (proxyId) => {
			const output = outputFor(proxyId);
			return isErr(output) ? output : ok(output.value.canvas);
		},
		redirect: (proxyId, target) => {
			const canvasId = owners.get(proxyId) ?? '';
			const live = outputs.get(canvasId);
			outputs.set(canvasId, target);
			return () => {
				// Released meanwhile: leave it released.
				if (outputs.get(canvasId) !== target) return;
				if (live) outputs.set(canvasId, live);
				else outputs.delete(canvasId);
			};
		},
		tap: (proxyId, listener) => {
			if (taps.has(proxyId)) return err(new OffscreenWebGLError('invalid-state', 'Already recording'));
			taps.set(proxyId, listener);
			return ok(() => void (taps.get(proxyId) === listener && taps.delete(proxyId)));
		},
	};

	const loadCapture = (load: LoadCapture) =>
		(capture ??= fromPromise(load(), OffscreenWebGLError.as('unsupported')).then((loaded) => {
			if (isErr(loaded)) capture = null;
			return isErr(loaded) ? loaded : ok(loaded.value.createCapture(access));
		}));

	/** Runs `task` with the capture module, in order with the session's other calls. */
	const withCapture = <A>(proxyId: string, load: LoadCapture, task: (capture: Capture) => A | Promise<A>) =>
		enqueue(proxyId, async () => {
			const loaded = await loadCapture(load);
			return isErr(loaded) ? loaded : task(loaded.value);
		});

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
		snapshot: (proxyId, options, load) => withCapture(proxyId, load, (capture) => capture.snapshot(proxyId, options)),
		record: async (proxyId, settings, hooks, load) => {
			if (settings.mode === 'offline') return withCapture(proxyId, load, (capture) => capture.offline(proxyId, settings, hooks));
			// Started in order with the session's calls, but recording does not hold them back.
			const started = await withCapture(proxyId, load, (capture) => capture.realtime(proxyId, settings, hooks));
			return 'done' in started ? started.done : started;
		},
	};
}
