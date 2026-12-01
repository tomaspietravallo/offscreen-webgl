/**
 * Owns the renderers that share a WebGL context (one per context type, created on first use): runs
 * each session's calls in order, presents painted frames into the session's canvas, and handles
 * context loss. Main-thread sessions call it
 * directly; in worker mode the worker host feeds it messages.
 */
import { OffscreenWebGLError } from './errors';
import { createFrameScheduler } from './frame-scheduler';
import { createRenderer, isRemoteMethod, type RunOnWorkerContextFn, type WebGLManager } from './renderer/renderer';
import { createSurface, type Surface, type SurfaceCanvas } from './renderer/surface';
import { err, isErr, isResult, ok, type Result } from './fx/result';

export type EngineEvent = { type: 'error'; error: OffscreenWebGLError } | { type: 'context-restored' };

export interface EngineInit {
	proxyId: string;
	canvasId: string;
	output?: OffscreenCanvas | HTMLCanvasElement;
	width: number;
	height: number;
	/** Render into the WebGL2 surface. Fails with `unsupported` where WebGL2 is unavailable. */
	webgl2?: boolean;
}

type Outcome = Promise<Result<unknown, OffscreenWebGLError>>;

export interface Engine {
	init(init: EngineInit): void;
	call(proxyId: string, method: string, args: readonly unknown[]): Outcome;
	run(proxyId: string, key: string, source: string, onEachFrame: boolean): Outcome;
	release(canvasId: string): void;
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
	const renderers = new Map<string, WebGLManager>();
	const failures = new Map<string, OffscreenWebGLError>();
	const queues = new Map<string, Promise<unknown>>();
	const outputs = new Map<string, Output>();
	const owners = new Map<string, string>();
	const surfaces = new Map<boolean, Result<Surface, OffscreenWebGLError>>();

	const onSurface = (surface: Surface, fn: (renderer: WebGLManager, proxyId: string) => void) =>
		renderers.forEach((renderer, proxyId) => renderer.surface === surface && fn(renderer, proxyId));

	const createSurfaceFor = (webgl2: boolean): Result<Surface, OffscreenWebGLError> => {
		const surface = createSurface(createCanvas(), { webgl2 });
		if (isErr(surface)) return surface;
		const canvas: EventTarget = surface.value.canvas;
		canvas.addEventListener('webglcontextlost', (event) => {
			event.preventDefault();
			const error = new OffscreenWebGLError('context-lost', 'The WebGL context was lost');
			onSurface(surface.value, (_, proxyId) => onEvent(proxyId, { type: 'error', error }));
		});
		canvas.addEventListener('webglcontextrestored', () =>
			onSurface(surface.value, (renderer, proxyId) => {
				const result = renderer.restoreContext();
				onEvent(proxyId, isErr(result) ? { type: 'error', error: result.error } : { type: 'context-restored' });
			})
		);
		return surface;
	};

	const surfaceFor = (webgl2: boolean): Result<Surface, OffscreenWebGLError> => {
		const existing = surfaces.get(webgl2);
		if (existing) return existing;
		const surface = createSurfaceFor(webgl2);
		surfaces.set(webgl2, surface);
		return surface;
	};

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

	const rendererFor = (proxyId: string): Result<WebGLManager, OffscreenWebGLError> => {
		const renderer = renderers.get(proxyId);
		if (renderer) return ok(renderer);
		return err(failures.get(proxyId) ?? new OffscreenWebGLError('invalid-state', `WebGLManager not initialized for ${proxyId}`));
	};

	const init = (init: EngineInit): Result<WebGLManager, OffscreenWebGLError> => {
		const surface = surfaceFor(!!init.webgl2);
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
					if (output) present(output, surface.value.canvas, width, height);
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
	};
}
