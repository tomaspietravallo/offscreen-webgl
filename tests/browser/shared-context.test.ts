import { describe, expect, it, vi } from 'vitest';
import { createRenderer } from '../../packages/core/src/renderer/renderer';
import { createSurface } from '../../packages/core/src/renderer/surface';
import { DEFAULT_VS_SHADER } from '../../packages/core/src/defaults';
import { createRuntime, type RuntimeMode, type Session } from '../../packages/core/src/runtime';
import { getOrThrow } from '../../packages/core/src/fx/result';
import { unwrap } from './helpers';

const gradient = `precision mediump float;
uniform vec2 u_resolution;
void main() { gl_FragColor = vec4(gl_FragCoord.xy / u_resolution, 0.0, 1.0); }`;
const red = 'precision mediump float; void main() { gl_FragColor = vec4(1., 0., 0., 1.); }';
const blueFromRed = `precision mediump float;
uniform sampler2D u_buffer0;
void main() { gl_FragColor = vec4(0., 0., texture2D(u_buffer0, vec2(.5)).r, 1.); }`;
const green = 'precision mediump float; void main() { gl_FragColor = vec4(0., 1., 0., 1.); }';

function pixel(canvas: HTMLCanvasElement, x: number, y: number): number[] {
	const copy = document.createElement('canvas');
	copy.width = canvas.width;
	copy.height = canvas.height;
	const context = copy.getContext('2d')!;
	context.drawImage(canvas, 0, 0);
	return Array.from(context.getImageData(x, y, 1, 1).data);
}

describe.each<Exclude<RuntimeMode, 'auto'>>(['worker', 'main-thread'])('shared context (%s)', (mode) => {
	const runtime = createRuntime({ mode });
	const connect = (canvas: HTMLCanvasElement): Session => getOrThrow(runtime.connect(canvas));

	it('renders independent local coordinates and multipass output with one context', async () => {
		const canvases = Array.from({ length: 20 }, () => {
			const canvas = document.createElement('canvas');
			canvas.width = 4;
			canvas.height = 4;
			return canvas;
		});
		const proxies = canvases.map((canvas) => connect(canvas));
		let firstDestroyed = false;
		try {
			await Promise.all(
				proxies.map(async (proxy, index) => {
					await unwrap(proxy.setVertexShader(DEFAULT_VS_SHADER));
					if (index === 1) await unwrap(proxy.setFragmentShaderGroups([[red], [blueFromRed]]));
					else await unwrap(proxy.setFragmentShaders([index % 2 ? red : gradient]));
					await unwrap(proxy.setupWholeScreenQuad());
					await unwrap(proxy.resize(4, 4));
				})
			);
			await vi.waitFor(() => {
				expect(pixel(canvases[0], 0, 3)).toEqual([32, 32, 0, 255]);
				expect(pixel(canvases[1], 1, 1)).toEqual([0, 0, 255, 255]);
				expect(pixel(canvases[19], 1, 1)).toEqual([255, 0, 0, 255]);
			});
			await expect(unwrap(proxies[19].setFragmentShaders(['invalid shader']))).rejects.toMatchObject({
				kind: 'compile',
				message: expect.stringMatching(/^Fragment shader failed to compile/),
			});
			await unwrap(proxies[0].destroy());
			firstDestroyed = true;
			await unwrap(proxies[19].paintCanvas());
			await vi.waitFor(() => expect(pixel(canvases[19], 1, 1)).toEqual([255, 0, 0, 255]));
		} finally {
			await Promise.all(proxies.slice(firstDestroyed ? 1 : 0).map((proxy) => unwrap(proxy.destroy())));
		}
	});

	it('presents the right region when canvases of different sizes share the context', async () => {
		const sizes: [number, number][] = [
			[4, 4],
			[16, 2],
			[2, 16],
		];
		const canvases = sizes.map(() => document.createElement('canvas'));
		const proxies = canvases.map((canvas) => connect(canvas));
		try {
			await Promise.all(
				proxies.map(async (proxy, index) => {
					const [width, height] = sizes[index];
					await unwrap(proxy.setVertexShader(DEFAULT_VS_SHADER));
					await unwrap(proxy.setFragmentShaders([gradient]));
					await unwrap(proxy.setupWholeScreenQuad());
					await unwrap(proxy.resize(width, height));
				})
			);
			await unwrap(proxies[0].paintCanvas());
			await vi.waitFor(() => {
				expect([canvases[0].width, canvases[0].height]).toEqual([4, 4]);
				expect(pixel(canvases[0], 0, 3)).toEqual([32, 32, 0, 255]);
				expect(pixel(canvases[0], 3, 0)).toEqual([223, 223, 0, 255]);
				expect(pixel(canvases[1], 15, 0)).toEqual([247, 191, 0, 255]);
				expect(pixel(canvases[2], 0, 15)).toEqual([64, 8, 0, 255]);
			});
		} finally {
			await Promise.all(proxies.map((proxy) => unwrap(proxy.destroy())));
		}
	});
});

function renderIntoSharedSurface() {
	const canvas = new OffscreenCanvas(1, 1);
	const surface = getOrThrow(createSurface(canvas));
	const create = (shader: string, size: number) => {
		const renderer = createRenderer(surface);
		getOrThrow(renderer.setVertexShader(DEFAULT_VS_SHADER));
		getOrThrow(renderer.setFragmentShaders([shader]));
		getOrThrow(renderer.setupWholeScreenQuad());
		getOrThrow(renderer.resize(size, size));
		return renderer;
	};
	return { canvas, gl: surface.gl, create };
}

describe('shared renderer surface', () => {
	it.each([false, true])('creates a color-only context without multisampling (webgl2: %s)', (webgl2) => {
		const { gl } = getOrThrow(createSurface(new OffscreenCanvas(1, 1), { webgl2 }));
		expect(gl.getContextAttributes()).toMatchObject({ antialias: false, depth: false, stencil: false });
	});

	it('clears only the painted region and restores scissor state', () => {
		const { gl, create } = renderIntoSharedSurface();
		const big = create(red, 32);
		const small = create(green, 4);
		const read = (x: number, y: number) => {
			const data = new Uint8Array(4);
			gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
			return Array.from(data);
		};
		try {
			getOrThrow(big.paintCanvas());
			gl.enable(gl.SCISSOR_TEST);
			gl.scissor(0, 0, 4, 4);
			gl.clear(gl.COLOR_BUFFER_BIT);
			gl.scissor(1, 2, 3, 4);
			getOrThrow(small.paintCanvas());
			expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true);
			expect(Array.from(gl.getParameter(gl.SCISSOR_BOX))).toEqual([1, 2, 3, 4]);

			gl.disable(gl.SCISSOR_TEST);
			getOrThrow(small.paintCanvas());
			expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(false);
			expect(read(0, 0)).toEqual([0, 255, 0, 255]);
			for (const [x, y] of [
				[4, 0],
				[0, 4],
				[31, 31],
			])
				expect(read(x, y)).toEqual([255, 0, 0, 255]);
		} finally {
			getOrThrow(big.destroy());
			getOrThrow(small.destroy());
		}
	});

	it('shrinks the shared canvas after the largest component goes away', () => {
		const { canvas, create } = renderIntoSharedSurface();
		const big = create(red, 64);
		const small = create(green, 4);
		try {
			const size = () => [canvas.width, canvas.height];
			expect(size()).toEqual([64, 64]);
			getOrThrow(big.resize(50, 50));
			expect(size()).toEqual([64, 64]);
			getOrThrow(big.destroy());
			expect(size()).toEqual([4, 4]);
			expect(small.paintCanvas()._tag).toBe('Ok');
		} finally {
			getOrThrow(big.destroy());
			getOrThrow(small.destroy());
		}
	});
});
