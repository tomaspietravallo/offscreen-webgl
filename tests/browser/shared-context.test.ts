import { describe, expect, it, vi } from 'vitest';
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
const tinted = `precision mediump float;
uniform vec2 u_resolution;
uniform float u_blue;
void main() { gl_FragColor = vec4(gl_FragCoord.xy / u_resolution, u_blue, 1.0); }`;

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

	async function create(fragmentShader: string, width: number, height: number) {
		const canvas = document.createElement('canvas');
		const proxy = connect(canvas);
		await unwrap(proxy.setVertexShader(DEFAULT_VS_SHADER));
		await unwrap(proxy.setFragmentShaders([fragmentShader]));
		await unwrap(proxy.setupWholeScreenQuad());
		await unwrap(proxy.updateUniforms({ u_resolution: [width, height], u_blue: 0 }));
		await unwrap(proxy.resize(width, height));
		return { canvas, proxy };
	}

	const sharedSize = (proxy: Session) =>
		unwrap(proxy.runOnContext('size', (manager) => [manager.getGLContext().canvas.width, manager.getGLContext().canvas.height]));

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
					await unwrap(proxy.updateUniform('u_resolution', [4, 4]));
					await unwrap(proxy.resize(4, 4));
				})
			);
			await vi.waitFor(() => {
				expect(pixel(canvases[0], 0, 3)).toEqual([32, 32, 0, 255]);
				expect(pixel(canvases[1], 1, 1)).toEqual([0, 0, 255, 255]);
				expect(pixel(canvases[19], 1, 1)).toEqual([255, 0, 0, 255]);
			});
			await unwrap(
				proxies[0].runOnContext('save', (manager) => {
					(globalThis as any).sharedTestContext = manager.getGLContext();
				})
			);
			await expect(
				unwrap(proxies[19].runOnContext('compare', (manager) => manager.getGLContext() === (globalThis as any).sharedTestContext))
			).resolves.toBe(true);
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
					await unwrap(proxy.updateUniform('u_resolution', [width, height]));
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

	it('clears only the painted region and restores scissor state', async () => {
		const big = await create(red, 32, 32);
		const small = await create(green, 4, 4);
		try {
			await unwrap(
				big.proxy.runOnContext('save', (manager) => {
					(globalThis as any).bigManager = manager;
				})
			);
			const result = await unwrap(
				small.proxy.runOnContext('probe', (manager) => {
					const gl = manager.getGLContext();
					const read = (x: number, y: number) => {
						const data = new Uint8Array(4);
						gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
						return Array.from(data);
					};
					(globalThis as any).bigManager.paintCanvas();
					gl.enable(gl.SCISSOR_TEST);
					gl.scissor(0, 0, 4, 4);
					gl.clear(gl.COLOR_BUFFER_BIT);
					gl.scissor(1, 2, 3, 4);
					manager.paintCanvas();
					const state = { enabled: gl.isEnabled(gl.SCISSOR_TEST), box: Array.from(gl.getParameter(gl.SCISSOR_BOX)) };
					gl.disable(gl.SCISSOR_TEST);
					manager.paintCanvas();
					return {
						...state,
						disabled: !gl.isEnabled(gl.SCISSOR_TEST),
						inside: read(0, 0),
						outside: [read(4, 0), read(0, 4), read(31, 31)],
					};
				})
			);
			expect(result).toEqual({
				enabled: true,
				box: [1, 2, 3, 4],
				disabled: true,
				inside: [0, 255, 0, 255],
				outside: [
					[255, 0, 0, 255],
					[255, 0, 0, 255],
					[255, 0, 0, 255],
				],
			});
			await vi.waitFor(() => {
				expect(pixel(big.canvas, 16, 16)).toEqual([255, 0, 0, 255]);
				expect(pixel(small.canvas, 3, 3)).toEqual([0, 255, 0, 255]);
			});
		} finally {
			await Promise.all([unwrap(big.proxy.destroy()), unwrap(small.proxy.destroy())]);
		}
	});

	it('shrinks the shared canvas after the largest component goes away', async () => {
		const big = await create(red, 64, 64);
		const small = await create(tinted, 4, 4);
		let bigDestroyed = false;
		try {
			await expect(sharedSize(small.proxy)).resolves.toEqual([64, 64]);
			await unwrap(big.proxy.resize(50, 50));
			await expect(sharedSize(small.proxy)).resolves.toEqual([64, 64]);
			await unwrap(big.proxy.destroy());
			bigDestroyed = true;
			await expect(sharedSize(small.proxy)).resolves.toEqual([4, 4]);
			void small.proxy.updateUniform('u_blue', 1);
			await unwrap(small.proxy.paintCanvas());
			await vi.waitFor(() => {
				expect(pixel(small.canvas, 0, 3)).toEqual([32, 32, 255, 255]);
				expect(pixel(small.canvas, 3, 0)).toEqual([223, 223, 255, 255]);
			});
		} finally {
			await Promise.all([unwrap(small.proxy.destroy()), bigDestroyed ? null : unwrap(big.proxy.destroy())]);
		}
	});
});
