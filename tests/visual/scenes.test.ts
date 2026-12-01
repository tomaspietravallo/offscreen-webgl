import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, defineOffscreenWebGL, type OffscreenWebGLElement, type RuntimeMode } from '../../packages/core/src';
import { DEFAULT_VS_SHADER } from '../../packages/core/src/defaults';
import { getOrThrow } from '../../packages/core/src/fx/result';
import { OffscreenWebGL } from '../../packages/react/src';
import { createSnapshotMatcher, pixelsOf } from './snapshot';

const WIDTH = 64;
const HEIGHT = 48;

const header = `precision highp float;
uniform vec2 u_resolution;
`;

const scenes: Record<string, string[][]> = {
	'uv-gradient': [
		[
			`${header}void main() {
	gl_FragColor = vec4(gl_FragCoord.xy / u_resolution, 0.25, 1.0);
}`,
		],
	],
	circle: [
		[
			`${header}void main() {
	float inside = step(length(gl_FragCoord.xy - u_resolution * 0.5), 14.0);
	gl_FragColor = vec4(mix(vec3(0.1, 0.1, 0.2), vec3(1.0, 0.75, 0.25), inside), 1.0);
}`,
		],
	],
	line: [
		[
			`${header}void main() {
	vec2 a = vec2(8.0, 8.0), b = u_resolution - 8.0, p = gl_FragCoord.xy;
	float t = clamp(dot(p - a, b - a) / dot(b - a, b - a), 0.0, 1.0);
	float ink = 1.0 - smoothstep(1.0, 2.5, distance(p, a + t * (b - a)));
	gl_FragColor = vec4(vec3(ink), 1.0);
}`,
		],
	],
	// The second pass mirrors and inverts the first pass's gradient, sampled from texture unit 0.
	multipass: [
		[`${header}void main() { gl_FragColor = vec4(gl_FragCoord.xy / u_resolution, 0.75, 1.0); }`],
		[
			`${header}uniform sampler2D u_buffer0;
void main() {
	vec2 uv = gl_FragCoord.xy / u_resolution;
	gl_FragColor = vec4(1.0 - texture2D(u_buffer0, vec2(1.0 - uv.x, uv.y)).rgb, 1.0);
}`,
		],
	],
};

const fragmentShader = (groups: string[][]) => (groups.length === 1 && groups[0].length === 1 ? groups[0][0] : groups);

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function container(): HTMLDivElement {
	const div = document.createElement('div');
	div.style.cssText = `width: ${WIDTH}px; height: ${HEIGHT}px`;
	document.body.appendChild(div);
	cleanups.push(() => div.remove());
	return div;
}

/** Waits until the output canvas holds an opaque frame (every scene is opaque) and returns its pixels. */
const painted = (find: () => HTMLCanvasElement | null) =>
	vi.waitFor(() => {
		const canvas = find();
		expect(canvas?.dataset.ready).toBe('true');
		expect([canvas!.width, canvas!.height]).toEqual([WIDTH, HEIGHT]);
		const image = pixelsOf(canvas!, WIDTH, HEIGHT);
		expect(image.data.every((value, index) => index % 4 !== 3 || value === 255)).toBe(true);
		return image;
	});

const matchSnapshot = createSnapshotMatcher();

it('renders at a device pixel ratio of 1', () => expect(window.devicePixelRatio).toBe(1));

describe.each<Exclude<RuntimeMode, 'auto'>>(['worker', 'main-thread'])('visual (%s)', (mode) => {
	const runtime = createRuntime({ mode });

	describe.each(Object.entries(scenes))('%s', (scene, groups) => {
		it('matches through <offscreen-webgl>', async () => {
			defineOffscreenWebGL();
			const element = document.createElement('offscreen-webgl') as OffscreenWebGLElement;
			element.runtime = runtime;
			element.fragmentShader = fragmentShader(groups);
			container().appendChild(element);
			const image = await painted(() => element.querySelector('canvas'));
			expect(runtime.mode).toBe(mode);
			await matchSnapshot(scene, `${mode}.element`, image);
		});

		it('matches through the React shim', async () => {
			const div = container();
			const root = createRoot(div);
			cleanups.unshift(() => root.unmount());
			root.render(createElement(OffscreenWebGL, { runtime, fragmentShader: fragmentShader(groups) }));
			await matchSnapshot(scene, `${mode}.react`, await painted(() => div.querySelector('canvas')));
		});

		it('matches readPixels on the renderer', async () => {
			const canvas = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT });
			const session = getOrThrow(runtime.connect(canvas));
			cleanups.push(() => void session.destroy());
			for (const step of [
				session.setVertexShader(DEFAULT_VS_SHADER),
				session.setFragmentShaderGroups(groups),
				session.setupWholeScreenQuad(),
				session.resize(WIDTH, HEIGHT),
				session.updateUniform('u_resolution', [WIDTH, HEIGHT]),
			]) {
				getOrThrow(await step);
			}
			// Serialised and compiled on the context, so it cannot close over WIDTH and HEIGHT.
			const read = getOrThrow(
				await session.runOnContext('read', (manager) => {
					manager.paintCanvas();
					const gl = manager.getGLContext();
					const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
					const data = new Uint8Array(width * height * 4);
					gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
					return { width, data };
				})
			);
			// The renderer paints the bottom-left corner of the shared surface, bottom row first.
			const image = new ImageData(WIDTH, HEIGHT);
			for (let y = 0; y < HEIGHT; y++) {
				const row = (HEIGHT - 1 - y) * read.width * 4;
				image.data.set(read.data.subarray(row, row + WIDTH * 4), y * WIDTH * 4);
			}
			await matchSnapshot(scene, `${mode}.renderer`, image);
		});
	});
});
