import { createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { OffscreenWebGL } from '../../packages/react/src';
import { createUniformStream } from '../../packages/core/src/uniform-stream';

const shader = `precision mediump float;
uniform vec3 u_color;
void main() { gl_FragColor = vec4(u_color, 1.0); }`;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function pixel(canvas: HTMLCanvasElement): number[] {
	const copy = document.createElement('canvas');
	copy.width = canvas.width;
	copy.height = canvas.height;
	const context = copy.getContext('2d')!;
	context.drawImage(canvas, 0, 0);
	return Array.from(context.getImageData(0, 0, 1, 1).data);
}

function mount(props: Record<string, unknown> = {}) {
	const container = document.createElement('div');
	document.body.appendChild(container);
	const root = createRoot(container);
	const render = (color: [number, number, number], extra: Record<string, unknown> = {}) =>
		root.render(
			createElement(
				'div',
				{ style: { width: 8, height: 8 } },
				createElement(OffscreenWebGL, { fragmentShader: shader, u_color: color, ...props, ...extra })
			)
		);
	const ready = () =>
		vi.waitFor(() => {
			const canvas = container.querySelector('canvas')!;
			expect(canvas?.dataset.ready).toBe('true');
			return canvas;
		});
	const cleanup = () => {
		root.unmount();
		container.remove();
	};
	return { container, root, render, ready, cleanup };
}

describe('pausing hidden components', () => {
	it('pauses offscreen components and repaints current uniforms on resume', async () => {
		const scroller = document.createElement('div');
		scroller.style.cssText = 'height: 40px; overflow: auto;';
		document.body.appendChild(scroller);
		const container = document.createElement('div');
		scroller.append(container, Object.assign(document.createElement('div'), { style: 'height: 2000px' }));
		const root = createRoot(container);
		const render = (color: [number, number, number]) =>
			root.render(
				createElement(
					'div',
					{ style: { width: 8, height: 8 } },
					createElement(OffscreenWebGL, { fragmentShader: shader, u_color: color })
				)
			);
		try {
			render([1, 0, 0]);
			const canvas = await vi.waitFor(() => {
				const canvas = container.querySelector('canvas')!;
				expect(canvas?.dataset.ready).toBe('true');
				expect(pixel(canvas)).toEqual([255, 0, 0, 255]);
				return canvas;
			});
			scroller.scrollTop = 1000;
			await wait(150);
			render([0, 1, 0]);
			await wait(150);
			expect(pixel(canvas)).toEqual([255, 0, 0, 255]);

			scroller.scrollTop = 0;
			await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 255, 0, 255]));
		} finally {
			root.unmount();
			scroller.remove();
		}
	});

	it('does not paint uniform stream changes while offscreen and shows the latest values on resume', async () => {
		const stream = createUniformStream({ u_color: [1, 0, 0] });
		const container = document.createElement('div');
		document.body.appendChild(container);
		const root = createRoot(container);
		try {
			root.render(
				createElement(
					'div',
					{ style: { width: 8, height: 8 } },
					createElement(OffscreenWebGL, { fragmentShader: shader, uniformStream: stream })
				)
			);
			const canvas = await vi.waitFor(() => {
				const canvas = container.querySelector('canvas')!;
				expect(canvas?.dataset.ready).toBe('true');
				expect(pixel(canvas)).toEqual([255, 0, 0, 255]);
				return canvas;
			});
			container.style.cssText = 'position: fixed; top: 5000px;';
			await wait(200);
			for (let i = 0; i < 20; i++) stream.set('u_color', [0, i / 19, 0]);
			await wait(200);
			expect(pixel(canvas)).toEqual([255, 0, 0, 255]);
			container.style.cssText = '';
			await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 255, 0, 255]));
		} finally {
			root.unmount();
			container.remove();
		}
	});

	it('keeps rendering offscreen when pauseWhenHidden is false', async () => {
		const { container, render, ready, cleanup } = mount({ pauseWhenHidden: false });
		try {
			container.style.cssText = 'position: fixed; top: 5000px;';
			render([1, 0, 0]);
			const canvas = await ready();
			await vi.waitFor(() => expect(pixel(canvas)).toEqual([255, 0, 0, 255]));
			render([0, 1, 0]);
			await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 255, 0, 255]));
		} finally {
			cleanup();
		}
	});

	it('pauses while the document is hidden', async () => {
		const { render, ready, cleanup } = mount();
		const setHidden = (hidden: boolean) => {
			if (hidden) Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
			else delete (document as any).visibilityState;
			document.dispatchEvent(new Event('visibilitychange'));
		};
		try {
			render([1, 0, 0]);
			const canvas = await ready();
			await vi.waitFor(() => expect(pixel(canvas)).toEqual([255, 0, 0, 255]));
			setHidden(true);
			render([0, 1, 0]);
			await wait(150);
			expect(pixel(canvas)).toEqual([255, 0, 0, 255]);
			setHidden(false);
			await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 255, 0, 255]));
		} finally {
			delete (document as any).visibilityState;
			cleanup();
		}
	});

	it.runIf(typeof ContentVisibilityAutoStateChangeEvent === 'function')(
		'pauses while content-visibility skips the component',
		async () => {
			const { container, render, ready, cleanup } = mount();
			const setSkipped = (skipped: boolean) =>
				container.dispatchEvent(new ContentVisibilityAutoStateChangeEvent('contentvisibilityautostatechange', { skipped }));
			try {
				render([1, 0, 0]);
				const canvas = await ready();
				await vi.waitFor(() => expect(pixel(canvas)).toEqual([255, 0, 0, 255]));
				setSkipped(true);
				render([0, 1, 0]);
				await wait(150);
				expect(pixel(canvas)).toEqual([255, 0, 0, 255]);
				setSkipped(false);
				await vi.waitFor(() => expect(pixel(canvas)).toEqual([0, 255, 0, 255]));
			} finally {
				cleanup();
			}
		}
	);
});

describe('component lifecycle in the worker', () => {
	it('creates one manager per component in StrictMode and releases them on unmount', async () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		const root = createRoot(container);
		const postMessage = vi.spyOn(Worker.prototype, 'postMessage');
		const commands = () => postMessage.mock.calls.flatMap(([message]) => (message.type === 'BATCH' ? message.messages : [message]));
		const initialized = () =>
			commands()
				.filter((command) => command.type === 'INIT')
				.map((command) => command.proxyId);
		const destroyed = () =>
			commands()
				.filter((command) => command.method === 'destroy')
				.map((command) => command.proxyId);
		try {
			root.render(
				createElement(
					StrictMode,
					null,
					...[0, 1, 2].map((key) =>
						createElement(
							'div',
							{ key, style: { width: 8, height: 8 } },
							createElement(OffscreenWebGL, { fragmentShader: shader, u_color: [1, 0, 0] })
						)
					)
				)
			);
			await vi.waitFor(() => {
				const canvases = container.querySelectorAll('canvas');
				expect(canvases).toHaveLength(3);
				for (const canvas of canvases) expect(pixel(canvas)).toEqual([255, 0, 0, 255]);
			});
			const ids = initialized();
			expect(ids).toHaveLength(3);
			expect(new Set(ids).size).toBe(3);
			expect(destroyed()).toEqual([]);
			root.unmount();
			await vi.waitFor(() => expect(destroyed().sort()).toEqual(ids.sort()));
		} finally {
			postMessage.mockRestore();
			container.remove();
		}
	});
});
