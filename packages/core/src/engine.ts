/**
 * Owns the renderers that share a WebGL context (one per context type, created on first use): runs
 * each session's calls in order, presents painted frames into the session's canvas, and handles
 * context loss. Main-thread sessions call it
 * directly; in worker mode the worker host feeds it messages.
 */
import { OffscreenWebGLError } from './errors';
import { createFrameScheduler } from './frame-scheduler';
import { createRenderer, isRemoteMethod, type WebGLManager } from './renderer/renderer';
import { createSurface, type ContextAttributes, type OutputColorSpace, type Surface, type SurfaceCanvas } from './renderer/surface';
import { err, isErr, isResult, ok, type Result } from './fx/result';

export type EngineEvent = { type: 'error'; error: OffscreenWebGLError } | { type: 'context-restored' };

export interface EngineInit {
	proxyId: string;
	canvasId: string;
	output?: OffscreenCanvas | HTMLCanvasElement;
	width: number;
	height: number;
	/** Use the WebGL2 surface; fails with `unsupported` where WebGL2 is unavailable. */
	webgl2: boolean;
	contextAttributes?: ContextAttributes;
	colorSpace?: OutputColorSpace;
	hdr?: boolean;
}

type Outcome = Promise<Result<unknown, OffscreenWebGLError>>;

export interface Engine {
	init(init: EngineInit): void;
	call(proxyId: string, method: string, args: readonly unknown[]): Outcome;
	release(canvasId: string): void;
}

type OutputSettings = CanvasRenderingContext2DSettings & {
	colorType?: 'unorm8' | 'float16';
	toneMapping?: { mode: 'standard' | 'extended' };
};
type Output = (CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D) & {
	getContextAttributes?(): OutputSettings;
};

function createOutput(canvas: SurfaceCanvas, { colorSpace = 'srgb', hdr = false }: EngineInit): Result<Output, OffscreenWebGLError> {
	const settings: OutputSettings = hdr ? { colorSpace, colorType: 'float16', toneMapping: { mode: 'extended' } } : { colorSpace };
	const output = (canvas as HTMLCanvasElement).getContext('2d', colorSpace !== 'srgb' || hdr ? settings : undefined) as Output | null;
	if (!output) return err(new OffscreenWebGLError('unsupported', '2D canvas rendering is not supported'));
	const attributes: OutputSettings | undefined = colorSpace !== 'srgb' || hdr ? output.getContextAttributes?.() : undefined;
	if (colorSpace === 'display-p3' && attributes?.colorSpace !== colorSpace) {
		return err(new OffscreenWebGLError('unsupported', 'Display P3 canvas output is not supported'));
	}
	if (hdr && (attributes?.colorType !== 'float16' || attributes.toneMapping?.mode !== 'extended')) {
		return err(new OffscreenWebGLError('unsupported', 'HDR output requires a float16 canvas with extended tone mapping'));
	}
	output.globalCompositeOperation = 'copy';
	return ok(output);
}

function present(output: Output, source: SurfaceCanvas, width: number, height: number): void {
	if (output.canvas.width !== width || output.canvas.height !== height) {
		output.canvas.width = width;
		output.canvas.height = height;
		output.globalCompositeOperation = 'copy';
	}
	// WebGL's origin is bottom-left, so the painted region sits at the bottom of the surface.
	output.drawImage(source, 0, source.height - height, width, height, 0, 0, width, height);
}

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
	const outputs = new Map<string, Result<Output, OffscreenWebGLError>>();
	const owners = new Map<string, string>();
	const surfaces = new Map<boolean, Result<Surface, OffscreenWebGLError>>();

	const onSurface = (surface: Surface, fn: (renderer: WebGLManager, proxyId: string) => void) =>
		renderers.forEach((renderer, proxyId) => renderer.surface === surface && fn(renderer, proxyId));

	const createSurfaceFor = (init: EngineInit): Result<Surface, OffscreenWebGLError> => {
		const surface = createSurface(createCanvas(), init);
		if (isErr(surface)) return surface;
		const canvas: EventTarget = surface.value.canvas;
		canvas.addEventListener('webglcontextlost', (event) => {
			event.preventDefault();
			const error = new OffscreenWebGLError('context-lost', 'The WebGL context was lost');
			onSurface(surface.value, (_, proxyId) => onEvent(proxyId, { type: 'error', error }));
		});
		canvas.addEventListener('webglcontextrestored', () => {
			const configured = surface.value.configureColorOutput();
			onSurface(surface.value, (renderer, proxyId) => {
				const result = isErr(configured) ? configured : renderer.restoreContext();
				onEvent(proxyId, isErr(result) ? { type: 'error', error: result.error } : { type: 'context-restored' });
			});
		});
		return surface;
	};

	const surfaceFor = (init: EngineInit): Result<Surface, OffscreenWebGLError> => {
		const existing = surfaces.get(init.webgl2);
		if (existing) return existing;
		const surface = createSurfaceFor(init);
		surfaces.set(init.webgl2, surface);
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
		// The runtime sends each output canvas only once, including when session setup fails.
		if (init.output) outputs.set(init.canvasId, createOutput(init.output, init));
		const output = outputs.get(init.canvasId);
		if (output && isErr(output)) return output;
		const surface = surfaceFor(init);
		if (isErr(surface)) return surface;
		return ok(
			createRenderer(surface.value, {
				width: init.width,
				height: init.height,
				scheduler,
				onPaint: (width, height) => {
					const output = outputs.get(init.canvasId);
					if (output?._tag === 'Ok') present(output.value, surface.value.canvas, width, height);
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
		release: (canvasId) => {
			outputs.delete(canvasId);
			owners.forEach((owner, proxyId) => {
				if (owner === canvasId) void enqueue(proxyId, () => invoke(proxyId, 'destroy', []));
			});
		},
	};
}
