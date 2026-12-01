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

	async function create(groups: string[][], webgl2 = true): Promise<{ canvas: HTMLCanvasElement; session: Session }> {
		const canvas = document.createElement('canvas');
		const session = getOrThrow(runtime.connect(canvas, { webgl2 }));
		cleanups.push(() => void session.destroy());
		await unwrap(session.setVertexShader(null));
		await unwrap(session.setFragmentShaderGroups(groups));
		await unwrap(session.setupWholeScreenQuad());
		await unwrap(session.resize(4, 4));
		return { canvas, session };
	}

	it('renders GLSL ES 3.00 next to WebGL1 sessions, each on its own context', async () => {
		const modern = await create([[red300]]);
		const legacy = await create([[red100]], false);
		await vi.waitFor(() => {
			expect(pixel(modern.canvas)).toEqual([255, 0, 0, 255]);
			expect(pixel(legacy.canvas)).toEqual([255, 0, 0, 255]);
		});
		const kind = (session: Session) =>
			unwrap(
				session.runOnContext('kind', (manager) => [
					manager.surface.webgl2,
					manager.getGLContext() instanceof WebGL2RenderingContext,
				])
			);
		await expect(kind(modern.session)).resolves.toEqual([true, true]);
		await expect(kind(legacy.session)).resolves.toEqual([false, false]);
	});

	it('ping-pongs ES 3.00 passes, and mixes ES 1.00 and ES 3.00 passes with default vertex shaders', async () => {
		const modern = await create([[red300], [blueFromRed300]]);
		const mixed = await create([[red100], [blueFromRed300]]);
		await vi.waitFor(() => {
			expect(pixel(modern.canvas, 1, 1)).toEqual([0, 0, 255, 255]);
			expect(pixel(mixed.canvas, 1, 1)).toEqual([0, 0, 255, 255]);
		});
	});

	it('uploads uint, uvec, bool, square and non-square matrix, and int array uniforms', async () => {
		const { canvas, session } = await create([[typed300]]);
		await unwrap(session.updateUniforms(typedValues as never));
		await unwrap(session.paintCanvas());
		await vi.waitFor(() => expect(pixel(canvas, 1, 1)).toEqual([0, 255, 0, 255]));
		await unwrap(session.checkWebGLVitals());
	});

	it('renders from the webgl2 attribute with matrix uniforms, and reconnects when it is toggled', async () => {
		defineOffscreenWebGL();
		const element = mount(
			`<offscreen-webgl webgl2 u_count="7" u_pair="1 4000000000" u_flag="true" u_m4="${typedValues.u_m4.join(' ')}" u_m23="0 1 2 3 4 5" u_ints="0, 0, -5"></offscreen-webgl>`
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

		element.removeAttribute('webgl2');
		await vi.waitFor(() => expect(errors).toContain('compile'));
		expect(element.dataset.ready).toBe('false');

		element.webgl2 = true;
		await vi.waitFor(() => expect(element.dataset.ready).toBe('true'));
		await vi.waitFor(() => expect(pixel(canvas, 1, 1)).toEqual([0, 255, 0, 255]));
	});

	it('streams the new uniform types', async () => {
		defineOffscreenWebGL();
		const element = mount('<offscreen-webgl webgl2></offscreen-webgl>');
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

	it('uses an ES 3.00 default fragment shader under webgl2', async () => {
		defineOffscreenWebGL();
		const element = mount('<offscreen-webgl webgl2></offscreen-webgl>');
		element.runtime = runtime;
		const canvas = await vi.waitFor(() => {
			expect(element.dataset.ready).toBe('true');
			return element.querySelector('canvas')!;
		});
		// The default shader paints the UV gradient: the top-left pixel is green-dominant.
		await vi.waitFor(() => expect(pixel(canvas, 0, 0)).toEqual([32, 223, 0, 255]));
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
	it('fails the session with kind unsupported and leaves WebGL1 sessions working', async () => {
		const getContext = OffscreenCanvas.prototype.getContext;
		vi.spyOn(OffscreenCanvas.prototype, 'getContext').mockImplementation(function (
			this: OffscreenCanvas,
			type: string,
			...rest: unknown[]
		) {
			return type === 'webgl2' ? null : (getContext as (...args: unknown[]) => unknown).call(this, type, ...rest);
		} as typeof getContext);
		const runtime = createRuntime({ mode: 'main-thread' });
		const modern = getOrThrow(runtime.connect(document.createElement('canvas'), { webgl2: true }));
		const legacy = getOrThrow(runtime.connect(document.createElement('canvas')));
		cleanups.push(
			() => void modern.destroy(),
			() => void legacy.destroy()
		);
		await expect(unwrap(modern.setVertexShader(null))).rejects.toMatchObject({
			kind: 'unsupported',
			message: 'WebGL2 is not supported',
		});
		await unwrap(legacy.setVertexShader(null));
	});
});
