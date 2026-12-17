import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	createRuntime,
	createUniformStream,
	defineOffscreenWebGL,
	OffscreenWebGLError,
	type OffscreenWebGLElement,
} from '../../packages/core/src';
import { OffscreenWebGL } from '../../packages/react/src';

const solid = `precision mediump float;
uniform vec3 u_color;
void main() { gl_FragColor = vec4(u_color, 1.0); }`;
const green = 'precision mediump float; void main() { gl_FragColor = vec4(0., 1., 0., 1.); }';

function pixel(canvas: HTMLCanvasElement): number[] {
	const copy = document.createElement('canvas');
	copy.width = canvas.width;
	copy.height = canvas.height;
	const context = copy.getContext('2d')!;
	context.drawImage(canvas, 0, 0);
	return Array.from(context.getImageData(0, 0, 1, 1).data);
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

const ready = (element: OffscreenWebGLElement) =>
	vi.waitFor(() => {
		expect(element.dataset.ready).toBe('true');
		return element.querySelector('canvas')!;
	});

describe('<offscreen-webgl>', () => {
	it('defines idempotently and refuses a tag owned by another element', () => {
		const first = defineOffscreenWebGL();
		expect(first._tag).toBe('Ok');
		expect(defineOffscreenWebGL()).toEqual(first);
		customElements.define('taken-webgl', class extends HTMLElement {});
		expect(defineOffscreenWebGL('taken-webgl')).toMatchObject({ _tag: 'Err', error: { kind: 'invalid-state' } });
	});

	it('renders from attributes, including u_* uniforms, and reacts to attribute changes', async () => {
		defineOffscreenWebGL();
		const element = mount(`<offscreen-webgl u_color="1, 0, 0"></offscreen-webgl>`);
		element.setAttribute('fragment-shader', solid);
		const canvas = await ready(element);
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([255, 0, 0, 255]));
		expect(canvas.dataset.ready).toBe('true');

		element.setAttribute('u_color', '0 0 1');
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 0, 255, 255]));

		// Properties take precedence over attributes.
		element.uniforms = { u_color: [0, 1, 0] };
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 255, 0, 255]));
	});

	it('rebuilds the pipeline when shaders change after it is ready', async () => {
		defineOffscreenWebGL();
		const element = mount('<offscreen-webgl></offscreen-webgl>');
		element.fragmentShader = solid;
		element.uniforms = { u_color: [1, 0, 0] };
		const canvas = await ready(element);
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([255, 0, 0, 255]));
		element.fragmentShader = green;
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 255, 0, 255]));
	});

	it('matches the snapped device-pixel size when a fractional canvas moves', async () => {
		defineOffscreenWebGL();
		const element = mount(
			'<offscreen-webgl><canvas style="position: fixed; left: .375px; top: 0; width: 8.25px; height: 6px; writing-mode: vertical-rl"></canvas></offscreen-webgl>'
		);
		const canvas = await ready(element);
		const size = () => [canvas.width, canvas.height];

		// At DPR 1, moving the canvas changes its snapped width while its CSS width stays 8.25px.
		await vi.waitFor(() => expect(size()).toEqual([9, 6]));
		canvas.style.left = '0px';
		await vi.waitFor(() => expect(size()).toEqual([8, 6]));
	});

	it('resizes using the CSS content box when device-pixel sizes are unavailable', async () => {
		defineOffscreenWebGL();
		vi.spyOn(ResizeObserverEntry.prototype, 'devicePixelContentBoxSize', 'get').mockReturnValue([]);
		vi.stubGlobal('ResizeObserverEntry', undefined);
		try {
			const element = mount('<offscreen-webgl><canvas style="width: 4px; height: 4px"></canvas></offscreen-webgl>');
			const canvas = await ready(element);
			canvas.style.width = '8.25px';
			await vi.waitFor(() => expect(canvas.width).toBe(Math.round(8.25 * window.devicePixelRatio)));
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('emits cancelable error events and recovers when the shader is fixed', async () => {
		defineOffscreenWebGL();
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const element = mount('<offscreen-webgl></offscreen-webgl>');
		const errors: OffscreenWebGLError[] = [];
		const onReady = vi.fn();
		element.addEventListener('error', (event) => {
			event.preventDefault();
			errors.push(event.detail);
		});
		element.addEventListener('ready', onReady);
		element.fragmentShader = 'not glsl';
		await vi.waitFor(() => expect(errors).toHaveLength(1));
		expect(errors[0]).toBeInstanceOf(OffscreenWebGLError);
		expect(errors[0].kind).toBe('compile');
		expect(element.state).toMatchObject({ ready: false, error: errors[0] });
		expect(consoleError).not.toHaveBeenCalled();

		element.fragmentShader = green;
		const canvas = await ready(element);
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 255, 0, 255]));
		expect(element.state.error).toBeNull();
		expect(onReady).toHaveBeenCalledTimes(1);
	});

	it('reports invalid uniform attributes without breaking rendering', async () => {
		defineOffscreenWebGL();
		const element = mount(`<offscreen-webgl u_color="red"></offscreen-webgl>`);
		const onError = vi.fn((event: Event) => event.preventDefault());
		element.addEventListener('error', onError);
		await vi.waitFor(() => expect(onError).toHaveBeenCalled());
		expect((onError.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ kind: 'invalid-input' });
		await ready(element);
	});

	it('keeps its session when moved within the document', async () => {
		defineOffscreenWebGL();
		const element = mount('<offscreen-webgl></offscreen-webgl>');
		await ready(element);
		const postMessage = vi.spyOn(Worker.prototype, 'postMessage');
		const other = document.createElement('div');
		other.style.cssText = 'width: 4px; height: 4px';
		document.body.appendChild(other);
		cleanups.push(() => other.remove());
		other.appendChild(element);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(
			postMessage.mock.calls.filter(([message]) => ['INIT', 'BATCH'].includes(message.type) || message.method === 'destroy')
		).toEqual([]);
		expect(element.dataset.ready).toBe('true');
	});

	it('picks up properties assigned before the element was defined', async () => {
		const element = mount('<late-webgl></late-webgl>') as OffscreenWebGLElement;
		element.fragmentShader = green;
		defineOffscreenWebGL('late-webgl');
		const canvas = await ready(element);
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 255, 0, 255]));
	});
});

describe('stats overlay', () => {
	it.each([undefined, 'main-thread'] as const)('shows live stats and can be turned off (mode: %s)', async (mode) => {
		defineOffscreenWebGL();
		const element = mount('<offscreen-webgl stats></offscreen-webgl>');
		if (mode) element.runtime = createRuntime({ mode });
		element.fragmentShader = solid;
		element.refreshRate = 60;
		const stream = createUniformStream({ u_color: [1, 0, 0] });
		element.uniformStream = stream;
		await ready(element);
		let greenValue = 0;
		const updates = setInterval(() => {
			greenValue = (greenValue + 1) % 10;
			stream.set('u_color', [0, greenValue / 9, 0]);
		}, 20);
		cleanups.push(() => clearInterval(updates));
		const overlay = () => element.querySelector<HTMLElement>('[data-offscreen-webgl-stats]');
		await vi.waitFor(() =>
			expect(overlay()?.textContent).toMatch(
				/^(worker|main-thread) · [1-9]\d* fps · paint [\d.]+ ms \(max [\d.]+\)\n4×4 px · 4×4 css · ready$/
			)
		);
		expect(element.style.position).toBe('relative');

		element.stats = false;
		await vi.waitFor(() => expect(overlay()).toBeNull());
		expect(element.style.position).toBe('');
	});
});

describe('main-thread rendering', () => {
	it('renders an element on the main thread without a worker', async () => {
		defineOffscreenWebGL();
		const runtime = createRuntime({ mode: 'main-thread' });
		const postMessage = vi.spyOn(Worker.prototype, 'postMessage');
		const element = mount('<offscreen-webgl></offscreen-webgl>');
		element.runtime = runtime;
		element.fragmentShader = solid;
		element.uniforms = { u_color: [1, 0, 0] };
		const canvas = await ready(element);
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([255, 0, 0, 255]));
		element.uniforms = { u_color: [0, 0, 1] };
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 0, 255, 255]));
		expect(runtime.mode).toBe('main-thread');
		expect(postMessage).not.toHaveBeenCalled();
	});

	it('accepts a runtime through the React shim', async () => {
		const runtime = createRuntime({ mode: 'main-thread' });
		const container = document.createElement('div');
		document.body.appendChild(container);
		const root = createRoot(container);
		cleanups.push(() => {
			root.unmount();
			container.remove();
		});
		const onReady = vi.fn();
		root.render(
			createElement(
				'div',
				{ style: { width: 4, height: 4 } },
				createElement(OffscreenWebGL, { runtime, fragmentShader: solid, u_color: [0, 1, 0], onReady })
			)
		);
		const canvas = await vi.waitFor(() => {
			const canvas = container.querySelector('canvas')!;
			expect(canvas?.dataset.ready).toBe('true');
			return canvas;
		});
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 255, 0, 255]));
		expect(onReady).toHaveBeenCalledTimes(1);
		expect(runtime.mode).toBe('main-thread');
	});
});

describe('sampler textures', () => {
	it.each(['worker', 'main-thread'] as const)('updates a static shader with images and live frames in %s', async (mode) => {
		defineOffscreenWebGL();
		const element = document.createElement('offscreen-webgl') as OffscreenWebGLElement;
		element.runtime = createRuntime({ mode });
		element.style.cssText = 'display:block;width:4px;height:4px';
		element.fragmentShader =
			'precision mediump float; uniform sampler2D u_image; void main(){gl_FragColor=texture2D(u_image,vec2(.5));}';
		const input = document.createElement('canvas');
		input.width = input.height = 3;
		const ctx = input.getContext('2d')!;
		const fill = (color: string) => {
			ctx.fillStyle = color;
			ctx.fillRect(0, 0, 3, 3);
		};
		fill('red');
		element.textures = { u_image: input.toDataURL() };
		document.body.append(element);
		cleanups.push(() => element.remove());
		const canvas = await ready(element);
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([255, 0, 0, 255]));
		const stream = input.captureStream(30);
		const track = stream.getVideoTracks()[0];
		cleanups.push(() => track.stop());
		element.textures = { u_image: stream };
		let color = 'blue';
		const timer = setInterval(() => fill(color), 35);
		cleanups.push(() => clearInterval(timer));
		await vi.waitFor(() => expect(pixel(canvas)[2]).toBeGreaterThan(245));
		color = 'lime';
		await vi.waitFor(() => expect(pixel(canvas)[1]).toBeGreaterThan(245));
		element.textures = {};
		await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 0, 0, 255]));
		expect(track.readyState).toBe('live');
	});
});

it('keeps caller bitmaps usable and binds external textures alongside the previous pass', async () => {
	defineOffscreenWebGL();
	const element = document.createElement('offscreen-webgl') as OffscreenWebGLElement;
	element.webgl2 = false;
	element.style.cssText = 'display:block;width:4px;height:4px';
	const bitmap = await createImageBitmap(new ImageData(new Uint8ClampedArray([255, 0, 0, 255]), 1, 1));
	cleanups.push(() => bitmap.close());
	element.textures = { u_red: bitmap };
	element.fragmentShader = [
		[green],
		[
			`precision mediump float;
 uniform sampler2D u_buffer0, u_red;
 void main(){gl_FragColor=texture2D(u_buffer0,vec2(.5))+texture2D(u_red,vec2(.5));}`,
		],
	];
	document.body.append(element);
	cleanups.push(() => element.remove());
	const canvas = await ready(element);
	await vi.waitFor(() => expect(pixel(canvas)).toEqual([255, 255, 0, 255]));
	expect(bitmap.width).toBe(1);
});
