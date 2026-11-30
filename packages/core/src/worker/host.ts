/**
 * Renderer-side message handling. All state lives inside `createWorkerHost`. The worker entry wires
 * it to `self`; in main-thread mode the runtime calls it directly. Same code path either way.
 */
import { OffscreenWebGLError } from '../errors';
import { createFrameScheduler } from '../frame-scheduler';
import type { Command, Reply, SessionCommand } from '../protocol';
import { createRenderer, isRemoteMethod, type RunOnWorkerContextFn, type WebGLManager } from '../renderer/renderer';
import { createSurface, type Surface, type SurfaceCanvas } from '../renderer/surface';
import { err, isErr, isResult, ok, type Result } from '../fx/result';

export interface WorkerHostOptions {
	post: (reply: Reply) => void;
	/** Creates the canvas backing the shared WebGL context. */
	createCanvas?: () => SurfaceCanvas;
}

export interface WorkerHost {
	dispatch(command: Command): void;
}

type Output = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Copies the painted region of the shared surface into a component's 2D output canvas. */
function present(output: Output, source: SurfaceCanvas, width: number, height: number): void {
	const canvas = output.canvas;
	if (canvas.width !== width || canvas.height !== height) {
		canvas.width = width;
		canvas.height = height;
		output.globalCompositeOperation = 'copy';
	}
	// WebGL's origin is bottom-left, so the painted region sits at the bottom of the surface.
	output.drawImage(source, 0, source.height - height, width, height, 0, 0, width, height);
}

// Running serialised user callbacks is the point of the `f_*` API.
const compileCallback = (source: string): RunOnWorkerContextFn =>
	// eslint-disable-next-line @typescript-eslint/no-implied-eval
	new Function('manager', 'frame', 'timeElapsed', `return (${source})(manager, frame, timeElapsed);`) as RunOnWorkerContextFn;

export function createWorkerHost({ post, createCanvas = () => new OffscreenCanvas(1, 1) }: WorkerHostOptions): WorkerHost {
	const scheduler = createFrameScheduler();
	const renderers = new Map<string, WebGLManager>();
	const failures = new Map<string, OffscreenWebGLError>();
	const queues = new Map<string, Promise<void>>();
	const outputs = new Map<string, Output>();
	const owners = new Map<string, string>();

	const reportError = (proxyId: string | undefined, error: unknown, id?: string) =>
		post({ type: 'ERROR', id, proxyId, error: OffscreenWebGLError.from(error).toJSON() });

	const surface: Result<Surface, OffscreenWebGLError> = createSurface(createCanvas());

	if (!isErr(surface)) {
		const canvas: EventTarget = surface.value.canvas;
		canvas.addEventListener('webglcontextlost', (event) => {
			event.preventDefault();
			renderers.forEach((_, proxyId) => post({ type: 'CONTEXT', proxyId, lost: true }));
		});
		canvas.addEventListener('webglcontextrestored', () => {
			renderers.forEach((renderer, proxyId) => {
				const result = renderer.restoreContext();
				if (isErr(result)) reportError(proxyId, result.error);
				else post({ type: 'CONTEXT', proxyId, lost: false });
			});
		});
	}

	const init = (command: Extract<Command, { type: 'INIT' }>): Result<void, OffscreenWebGLError> => {
		if (isErr(surface)) return surface;
		if (command.output) {
			const output = (command.output as HTMLCanvasElement).getContext('2d') as Output | null;
			if (!output) return err(new OffscreenWebGLError('unsupported', '2D canvas rendering is not supported'));
			output.globalCompositeOperation = 'copy';
			outputs.set(command.canvasId, output);
		}
		const source = surface.value.canvas;
		const renderer = createRenderer(surface.value, {
			width: command.width,
			height: command.height,
			scheduler,
			onPaint: (width, height) => {
				const output = outputs.get(command.canvasId);
				if (output) present(output, source, width, height);
			},
			onError: (error) => reportError(command.proxyId, error),
		});
		renderers.set(command.proxyId, renderer);
		owners.set(command.proxyId, command.canvasId);
		failures.delete(command.proxyId);
		return ok(undefined);
	};

	const forget = (proxyId: string) => {
		renderers.delete(proxyId);
		owners.delete(proxyId);
		failures.delete(proxyId);
	};

	/** Runs one session command. Resolves to the value to send back, or a typed failure. */
	const execute = async (command: Exclude<SessionCommand, { type: 'INIT' }>): Promise<Result<unknown, OffscreenWebGLError>> => {
		const renderer = renderers.get(command.proxyId);
		const isDestroy = command.type === 'CALL_METHOD' && command.method === 'destroy';
		if (!renderer && isDestroy) return (forget(command.proxyId), ok(null));
		if (!renderer) {
			return err(
				failures.get(command.proxyId) ??
					new OffscreenWebGLError('invalid-state', `WebGLManager not initialized for ${command.proxyId}`)
			);
		}

		if (command.type === 'EVAL_FN') {
			try {
				return ok(await renderer.runOnContext(command.key, compileCallback(command.fn), command.onEachFrame));
			} catch (cause) {
				return err(new OffscreenWebGLError('callback', `${command.key} threw`, cause));
			}
		}

		if (!isRemoteMethod(command.method)) {
			return err(new OffscreenWebGLError('invalid-input', `Method ${String(command.method)} not found`));
		}
		// Renderer methods are closures over the renderer's state, so calling them unbound is safe.
		const method = Reflect.get(renderer, command.method) as (...args: unknown[]) => unknown;
		const result = await Promise.resolve()
			.then(() => method(...command.args))
			.then(ok, (cause: unknown) => err(OffscreenWebGLError.from(cause)));
		if (isDestroy) forget(command.proxyId);
		if (isErr(result)) return result;
		// Renderer methods return Results holding WebGL objects that cannot be cloned; send only the outcome.
		const value = result.value;
		if (isResult(value)) return isErr(value) ? err(OffscreenWebGLError.from(value.error)) : ok(null);
		return ok(value ?? null);
	};

	const handle = async (command: SessionCommand): Promise<void> => {
		if (command.type === 'INIT') {
			const result = init(command);
			if (isErr(result)) failures.set(command.proxyId, result.error);
			return;
		}
		const result = await execute(command);
		if (isErr(result)) reportError(command.proxyId, result.error, command.id);
		else if (command.async && command.id) post({ type: 'RESPONSE', id: command.id, result: result.value });
	};

	/** Commands for one session run strictly in order, even when some of them are asynchronous. */
	const enqueue = (command: SessionCommand) => {
		const queue = (queues.get(command.proxyId) ?? Promise.resolve()).then(() => handle(command));
		queues.set(command.proxyId, queue);
		void queue.finally(() => {
			if (queues.get(command.proxyId) === queue) queues.delete(command.proxyId);
		});
	};

	const dispatch = (command: Command): void => {
		switch (command?.type) {
			case 'BATCH':
				return command.messages.forEach(dispatch);
			case 'RELEASE':
				outputs.delete(command.canvasId);
				return owners.forEach((canvasId, proxyId) => {
					if (canvasId === command.canvasId) dispatch({ type: 'CALL_METHOD', proxyId, method: 'destroy', args: [] });
				});
			case 'INIT':
			case 'CALL_METHOD':
			case 'EVAL_FN':
				return enqueue(command);
		}
	};

	return { dispatch };
}
