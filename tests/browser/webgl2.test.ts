import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	createRuntime,
	createUniformStream,
	defineOffscreenWebGL,
	type OffscreenWebGLElement,
	type RuntimeMode,
	type Session,
} from '../../packages/core/src';
import { getOrThrow } from '../../packages/core/src/fx/result';
import { OffscreenWebGL } from '../../packages/react/src';
import { unwrap } from './helpers';

const red300 = `#version 300 es
precision highp float;
out vec4 color;
void main() { color = vec4(1., 0., 0., 1.); }`;
const red100 = 'precision mediump float; void main() { gl_FragColor = vec4(1., 0., 0., 1.); }';
const blueFromRed300 = `#version 300 es
precision highp float;
uniform sampler2D u_buffer0;
out vec4 color;
void main() { color = vec4(0., 0., texture(u_buffer0, vec2(.5)).r, 1.); }`;
// Green only when every uniform holds the value the tests upload. Matrices are column-major.
const typed300 = `#version 300 es
precision highp float;
uniform uint u_count;
uniform uvec2 u_pair;
uniform bool u_flag;
uniform mat4 u_m4;
uniform mat2x3 u_m23;
uniform int u_ints[3];
out vec4 color;
void main() {
  bool ok = u_count == 7u && u_pair == uvec2(1u, 4000000000u) && u_flag
    && u_m4[3] == vec4(12., 13., 14., 15.) && u_m23[1] == vec3(3., 4., 5.) && u_ints[2] == -5;
  color = ok ? vec4(0., 1., 0., 1.) : vec4(1., 0., 0., 1.);
}`;
const typedValues = {
	u_count: 7,
	u_pair: [1, 4000000000],
	u_flag: true,
	u_m4: Array.from({ length: 16 }, (_, index) => index),
	u_m23: [0, 1, 2, 3, 4, 5],
	u_ints: [0, 0, -5],
} as const;

function pixel(canvas: HTMLCanvasElement, x = 0, y = 0): number[] {
	const copy = document.createElement('canvas');
	copy.width = canvas.width;
	copy.height = canvas.height;
	const context = copy.getContext('2d')!;
	context.drawImage(canvas, 0, 0);
	return Array.from(context.getImageData(x, y, 1, 1).data);
}

const cleanups: (() => void)[] = [];
afterEach(() => {
	cleanups.splice(0).forEach((cleanup) => cleanup());
	vi.restoreAllMocks();
});

function mount(html: string): OffscreenWebGLElement {
	const container = document.createElement('div');
	container.style.cssText = 'width: 4px; height: 4px';
	container.innerHTML = html;
	document.body.appendChild(container);
	cleanups.push(() => container.remove());
	return container.firstElementChild as OffscreenWebGLElement;
}

describe.each<Exclude<RuntimeMode, 'auto'>>(['worker', 'main-thread'])('WebGL2 (%s)', (mode) => {
	const runtime = createRuntime({ mode });

	async function create(groups: string[][], webgl2?: boolean): Promise<{ canvas: HTMLCanvasElement; session: Session }> {
		const canvas = document.createElement('canvas');
		const session = getOrThrow(runtime.connect(canvas, { webgl2 }));
		cleanups.push(() => void session.destroy());
		await unwrap(session.setVertexShader(null));
		await unwrap(session.setFragmentShaderGroups(groups));
		await unwrap(session.setupWholeScreenQuad());
		await unwrap(session.resize(4, 4));
		return { canvas, session };
	}

	it('renders GLSL ES 3.00 by default, next to WebGL1 sessions on their own context', async () => {
		const modern = await create([[red300]]);
		const legacy = await create([[red100]], false);
		await vi.waitFor(() => {
			expect(pixel(modern.canvas)).toEqual([255, 0, 0, 255]);
			expect(pixel(legacy.canvas)).toEqual([255, 0, 0, 255]);
		});
		await expect(unwrap(legacy.session.setFragmentShaders([red300]))).rejects.toMatchObject({ kind: 'compile' });
	});

	it('ping-pongs ES 3.00 passes, and mixes ES 1.00 and ES 3.00 passes with default vertex shaders', async () => {
		const modern = await create([[red300], [blueFromRed300]]);
		const mixed = await create([[red100], [blueFromRed300]]);
		await vi.waitFor(() => {
			expect(pixel(modern.canvas, 1, 1)).toEqual([0, 0, 255, 255]);
			expect(pixel(mixed.canvas, 1, 1)).toEqual([0, 0, 255, 255]);
		});
	});

	it('animates when a built-in frame uniform is active only in an intermediate pass', async () => {
		const animated300 = `#version 300 es
precision highp float;
uniform highp uint u_frame;
out vec4 color;
void main() { color = vec4(u_frame == 0u ? 0.0 : 1.0, 0., 0., 1.); }`;
		const { canvas, session } = await create([[animated300], [blueFromRed300]]);
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 0, 255, 255]));

		await expect(unwrap(session.updateUniform('u_frame', 0))).rejects.toMatchObject({ kind: 'invalid-input' });
		await unwrap(session.checkWebGLVitals());
	});

	it('uploads uint, uvec, bool, square and non-square matrix, and int array uniforms', async () => {
		const { canvas, session } = await create([[typed300]]);
		await unwrap(session.updateUniforms(typedValues as never));
		await unwrap(session.paintCanvas());
		await vi.waitFor(() => expect(pixel(canvas, 1, 1)).toEqual([0, 255, 0, 255]));
		await unwrap(session.checkWebGLVitals());
	});

	it('renders with matrix uniform attributes, and reconnects when webgl2 is toggled', async () => {
		defineOffscreenWebGL();
		const element = mount(
			`<offscreen-webgl u_count="7" u_pair="1 4000000000" u_flag="true" u_m4="${typedValues.u_m4.join(' ')}" u_m23="0 1 2 3 4 5" u_ints="0, 0, -5"></offscreen-webgl>`
		);
		element.runtime = runtime;
		element.fragmentShader = typed300;
		const errors: string[] = [];
		element.addEventListener('error', (event) => (event.preventDefault(), errors.push(event.detail.kind)));
		const canvas = await vi.waitFor(() => {
			expect(element.dataset.ready).toBe('true');
			return element.querySelector('canvas')!;
		});
		await vi.waitFor(() => expect(pixel(canvas, 1, 1)).toEqual([0, 255, 0, 255]));

		element.setAttribute('webgl2', 'false');
		await vi.waitFor(() => expect(errors).toContain('compile'));
		expect(element.webgl2).toBe(false);
		expect(element.dataset.ready).toBe('false');

		element.removeAttribute('webgl2');
		await vi.waitFor(() => expect(element.dataset.ready).toBe('true'));
		await vi.waitFor(() => expect(pixel(canvas, 1, 1)).toEqual([0, 255, 0, 255]));
		expect(element.webgl2).toBe(true);
	});

	it('streams the new uniform types', async () => {
		defineOffscreenWebGL();
		const element = mount('<offscreen-webgl></offscreen-webgl>');
		const stream = createUniformStream(typedValues);
		element.runtime = runtime;
		element.configure({ fragmentShader: typed300, uniformStream: stream });
		const canvas = await vi.waitFor(() => {
			expect(element.dataset.ready).toBe('true');
			return element.querySelector('canvas')!;
		});
		await vi.waitFor(() => expect(pixel(canvas, 1, 1)).toEqual([0, 255, 0, 255]));
		stream.set('u_flag', false);
		await vi.waitFor(() => expect(pixel(canvas, 1, 1)).toEqual([255, 0, 0, 255]));
	});

	it('forwards the webgl2 prop from React', async () => {
		const container = document.createElement('div');
		container.style.cssText = 'width: 4px; height: 4px';
		document.body.appendChild(container);
		const root = createRoot(container);
		cleanups.push(() => (root.unmount(), container.remove()));
		const onError = vi.fn();
		root.render(createElement(OffscreenWebGL, { webgl2: true, runtime, fragmentShader: red300, onError }));
		const canvas = await vi.waitFor(() => {
			expect(container.querySelector('offscreen-webgl')?.getAttribute('data-ready')).toBe('true');
			return container.querySelector('canvas')!;
		});
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([255, 0, 0, 255]));
		expect(onError).not.toHaveBeenCalled();
	});
});

describe('WebGL2 unavailable', () => {
	it('fails with unsupported unless webgl2 is false', async () => {
		const getContext = OffscreenCanvas.prototype.getContext;
		vi.spyOn(OffscreenCanvas.prototype, 'getContext').mockImplementation(function (
			this: OffscreenCanvas,
			type: string,
			...rest: unknown[]
		) {
			return type === 'webgl2' ? null : (getContext as (...args: unknown[]) => unknown).call(this, type, ...rest);
		} as typeof getContext);
		const runtime = createRuntime({ mode: 'main-thread' });
		const modern = getOrThrow(runtime.connect(document.createElement('canvas')));
		const legacy = getOrThrow(runtime.connect(document.createElement('canvas'), { webgl2: false }));
		cleanups.push(
			() => void modern.destroy(),
			() => void legacy.destroy()
		);
		await expect(unwrap(modern.setVertexShader(null))).rejects.toMatchObject({
			kind: 'unsupported',
			message: expect.stringMatching(/^WebGL2 is not supported/),
		});
		await unwrap(legacy.setVertexShader(null));
		await unwrap(legacy.setFragmentShaders([red100]));
	});
});
