/**
 * A surface is one WebGL context shared by many renderers. Each renderer draws into the bottom-left
 * corner at its own size, and the surface keeps the backing canvas just large enough for the
 * largest active renderer.
 */
import { OffscreenWebGLError } from '../errors';
import { err, isErr, ok, unit, type Result } from '../fx/result';
import type { GL } from './webgl';

export type SurfaceCanvas = HTMLCanvasElement | OffscreenCanvas;
export type ContextAttributes = Pick<WebGLContextAttributes, 'antialias' | 'depth' | 'stencil'>;
export type OutputColorSpace = 'srgb' | 'display-p3';

interface SurfaceOptions {
	webgl2?: boolean;
	contextAttributes?: ContextAttributes;
	colorSpace?: OutputColorSpace;
	hdr?: boolean;
}

interface WebGL2DrawingBuffer extends WebGL2RenderingContext {
	readonly drawingBufferFormat?: number;
	drawingBufferStorage?(format: number, width: number, height: number): void;
}

export interface SurfaceDemand {
	readonly width: number;
	readonly height: number;
	/** Only renderers with linked programs claim space. */
	readonly active: boolean;
}

export interface SurfaceClaim {
	update(demand: SurfaceDemand): void;
	release(): void;
}

export interface Surface {
	readonly canvas: SurfaceCanvas;
	readonly gl: GL;
	/** Whether `gl` is a WebGL2 context. */
	readonly webgl2: boolean;
	readonly hdr: boolean;
	configureColorOutput(): Result<void, OffscreenWebGLError>;
	claim(demand: SurfaceDemand): SurfaceClaim;
	/** Grows or shrinks the backing canvas to fit the current demands. */
	fit(): void;
}

type Size = readonly [width: number, height: number];

/** The backing size needed for `demands`, or `null` if the current size is fine. Pure. */
export function fitSize(current: Size, demands: Iterable<SurfaceDemand>): Size | null {
	const [width, height] = Array.from(demands)
		.filter((demand) => demand.active)
		.reduce<Size>(([w, h], demand) => [Math.max(w, demand.width), Math.max(h, demand.height)], [1, 1]);
	// Shrink only when the canvas is much larger than needed, to avoid thrashing on small resizes.
	if (current[0] * current[1] > 2 * width * height) return [width, height];
	if (current[0] < width || current[1] < height) return [Math.max(current[0], width), Math.max(current[1], height)];
	return null;
}

export function createSurface(
	canvas: SurfaceCanvas,
	{ webgl2 = false, contextAttributes, colorSpace = 'srgb', hdr = false }: SurfaceOptions = {}
): Result<Surface, OffscreenWebGLError> {
	const { antialias = false, depth = false, stencil = false } = contextAttributes ?? {};
	const gl = (canvas as HTMLCanvasElement).getContext(webgl2 ? 'webgl2' : 'webgl', { antialias, depth, stencil }) as GL | null;
	if (!gl)
		return err(
			new OffscreenWebGLError(
				'unsupported',
				webgl2 ? 'WebGL2 is not supported; set webgl2 to false to render with WebGL1' : 'WebGL is not supported'
			)
		);

	const configureColorOutput = (): Result<void, OffscreenWebGLError> => {
		if (colorSpace === 'display-p3') {
			if ('drawingBufferColorSpace' in gl) gl.drawingBufferColorSpace = colorSpace;
			if (gl.drawingBufferColorSpace !== colorSpace) {
				return err(new OffscreenWebGLError('unsupported', 'Display P3 WebGL drawing buffers are not supported'));
			}
		}
		if (hdr) {
			const buffer = gl as WebGL2DrawingBuffer;
			if (!webgl2 || !buffer.drawingBufferStorage || !buffer.getExtension('EXT_color_buffer_float')) {
				return err(new OffscreenWebGLError('unsupported', 'HDR output requires WebGL2 with float drawing buffer support'));
			}
			buffer.drawingBufferStorage(buffer.RGBA16F, buffer.drawingBufferWidth, buffer.drawingBufferHeight);
			if (buffer.drawingBufferFormat !== buffer.RGBA16F) {
				return err(new OffscreenWebGLError('unsupported', 'The WebGL drawing buffer could not be configured for HDR output'));
			}
		}
		return unit;
	};
	const configured = configureColorOutput();
	if (isErr(configured)) return configured;

	const demands = new Map<SurfaceClaim, SurfaceDemand>();

	const fit = () => {
		const next = fitSize([canvas.width, canvas.height], demands.values());
		if (!next) return;
		canvas.width = next[0];
		canvas.height = next[1];
	};

	return ok({
		canvas,
		gl,
		webgl2,
		hdr,
		configureColorOutput,
		claim(initial) {
			const claim: SurfaceClaim = {
				update: (demand) => void (demands.has(claim) && demands.set(claim, demand)),
				release: () => {
					if (demands.delete(claim)) fit();
				},
			};
			demands.set(claim, initial);
			return claim;
		},
		fit,
	});
}
