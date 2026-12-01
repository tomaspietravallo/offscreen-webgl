import { createElement, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	createRuntime,
	defineOffscreenWebGL,
	type OffscreenWebGLElement,
	type RuntimeMode,
	type WebGLManager,
} from '../../packages/core/src';
import { OffscreenWebGL } from '../../packages/react/src';
import { record, snapshot } from '../../packages/core/src/capture';
import { DEFAULT_VS_SHADER } from '../../packages/core/src/defaults';
import { getOrThrow } from '../../packages/core/src/fx/result';
import { unwrap } from './helpers';

const RED = 'precision mediump float; void main() { gl_FragColor = vec4(1., 0., 0., 1.); }';
/** Red follows the clock: u_t is set from timeElapsed by an f_eachFrame callback. */
const CLOCKED = 'precision mediump float; uniform float u_t; void main() { gl_FragColor = vec4(u_t, 0., 0., 1.); }';
const clock = (manager: WebGLManager, _frame: number, timeElapsed: number) => {
	manager.updateUniform('u_t', (timeElapsed % 1000) / 1000);
	manager.paintCanvas();
};

const cleanups: (() => void)[] = [];
afterEach(() => {
	cleanups.splice(0).forEach((cleanup) => cleanup());
	vi.restoreAllMocks();
});

function mount(mode: Exclude<RuntimeMode, 'auto'>, configure: (element: OffscreenWebGLElement) => void) {
	defineOffscreenWebGL();
	const container = document.createElement('div');
	container.style.cssText = 'width: 32px; height: 32px';
	const element = document.createElement('offscreen-webgl') as OffscreenWebGLElement;
	element.runtime = createRuntime({ mode });
	configure(element);
	container.appendChild(element);
	document.body.appendChild(container);
	cleanups.push(() => container.remove());
	return element;
}

const ready = (element: OffscreenWebGLElement) => vi.waitFor(() => expect(element.dataset.ready).toBe('true'));

async function pixelOf(source: CanvasImageSource, width: number, height: number, x = 0, y = 0) {
	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d')!;
	context.drawImage(source, 0, 0);
	return Array.from(context.getImageData(x, y, 1, 1).data);
}

async function loadVideo(blob: Blob) {
	const video = document.createElement('video');
	video.muted = true;
	video.src = URL.createObjectURL(blob);
	cleanups.push(() => URL.revokeObjectURL(video.src));
	await new Promise((resolve, reject) => {
		video.onloadeddata = resolve;
		video.onerror = () => reject(video.error);
	});
	return video;
}

/** The center pixel of every frame, decoded with WebCodecs (seeking a <video> can paint a stale frame). */
async function decodePixels(codec: string, blocks: { time: number; key: boolean; data: Uint8Array }[], description?: Uint8Array) {
	const pixels: Promise<number[]>[] = [];
	const decoder = new VideoDecoder({
		output: (frame) => {
			pixels.push(pixelOf(frame, frame.displayWidth, frame.displayHeight, frame.displayWidth >> 1, frame.displayHeight >> 1));
			frame.close();
		},
		error: (error) => {
			throw error;
		},
	});
	decoder.configure({ codec, description });
	blocks.forEach(({ time, key, data }) =>
		decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: time * 1000, data }))
	);
	await decoder.flush();
	decoder.close();
	return Promise.all(pixels);
}

/** EBML children between `start` and `end`, as [id, bodyStart, bodyEnd]. */
function ebml(bytes: Uint8Array, start = 0, end = bytes.length) {
	const children: [number, number, number][] = [];
	const vint = (at: number, keepMarker: boolean) => {
		const length = Math.clz32(bytes[at]) - 23;
		let value = keepMarker ? bytes[at] : bytes[at] & (0xff >> length);
		for (let i = 1; i < length; i++) value = value * 256 + bytes[at + i];
		return [value, length];
	};
	for (let at = start; at < end;) {
		const [id, idLength] = vint(at, true);
		const [size, sizeLength] = vint(at + idLength, false);
		const body = at + idLength + sizeLength;
		children.push([id, body, body + size]);
		at = body + size;
	}
	return children;
}

/** The blocks of a WebM file (time in ms), checking the structure on the way. */
function webmBlocks(bytes: Uint8Array) {
	const [header, segment] = ebml(bytes);
	expect(header[0]).toBe(0x1a45dfa3);
	expect(
		new TextDecoder().decode(
			bytes.subarray(
				...ebml(bytes, header[1], header[2])
					.find(([id]) => id === 0x4282)!
					.slice(1)
			)
		)
	).toBe('webm');
	expect(segment[0]).toBe(0x18538067);
	expect(segment[2]).toBe(bytes.length);
	return ebml(bytes, segment[1], segment[2])
		.filter(([id]) => id === 0x1f43b675)
		.flatMap(([, start, end]) => {
			const children = ebml(bytes, start, end);
			const [, at, stop] = children.find(([id]) => id === 0xe7)!;
			const base = bytes.subarray(at, stop).reduce((value, byte) => value * 256 + byte, 0);
			return children
				.filter(([id]) => id === 0xa3)
				.map(([, body, end]) => ({
					time: base + new DataView(bytes.buffer, bytes.byteOffset + body + 1, 2).getInt16(0),
					key: (bytes[body + 3] & 0x80) !== 0,
					data: bytes.subarray(body + 4, end),
				}));
		});
}

/** Box bodies of an MP4 file along a path, e.g. ['moov', 'trak']. */
function mp4Box(bytes: Uint8Array, path: string[], start = 0, end = bytes.length): Uint8Array {
	const view = new DataView(bytes.buffer, bytes.byteOffset);
	for (let at = start; at < end;) {
		const size = view.getUint32(at);
		const type = new TextDecoder().decode(bytes.subarray(at + 4, at + 8));
		if (type === path[0])
			return path.length === 1 ? bytes.subarray(at + 8, at + size) : mp4Box(bytes, path.slice(1), at + 8, at + size);
		at += size;
	}
	throw new Error(`Missing ${path[0]}`);
}

/** The body of the first box of this type anywhere in the file. */
function findBox(bytes: Uint8Array, type: string) {
	const name = new TextEncoder().encode(type);
	for (let at = 4; at < bytes.length - 4; at++)
		if (name.every((byte, i) => bytes[at + i] === byte)) {
			const size = new DataView(bytes.buffer, bytes.byteOffset + at - 4, 4).getUint32(0);
			return bytes.subarray(at + 4, at - 4 + size);
		}
	throw new Error(`Missing ${type}`);
}

const supports = async (codec: string) =>
	typeof VideoEncoder !== 'undefined' && !!(await VideoEncoder.isConfigSupported({ codec, width: 32, height: 32 })).supported;

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

describe.each<Exclude<RuntimeMode, 'auto'>>(['worker', 'main-thread'])('capture (%s)', (mode) => {
	it('snapshots the current frame as PNG, WebP or JPEG', async () => {
		const element = mount(mode, (element) => (element.fragmentShader = RED));
		await ready(element);

		const png = await unwrap(snapshot(element));
		expect(png.type).toBe('image/png');
		const bitmap = await createImageBitmap(png);
		expect([bitmap.width, bitmap.height]).toEqual([element.querySelector('canvas')!.width, element.querySelector('canvas')!.height]);
		expect(await pixelOf(bitmap, bitmap.width, bitmap.height)).toEqual([255, 0, 0, 255]);

		const jpeg = await unwrap(snapshot(element, { type: 'image/jpeg', quality: 0.9 }));
		expect(jpeg.type).toBe('image/jpeg');
		const [r, g, b] = await pixelOf(await createImageBitmap(jpeg), 1, 1);
		expect(r).toBeGreaterThan(240);
		expect(g + b).toBeLessThan(20);
		expect((await unwrap(snapshot(element, { type: 'image/webp' }))).type).toBe('image/webp');
	});

	it('rejects bad options and captures before ready', async () => {
		const element = mount(mode, (element) => (element.fragmentShader = RED));
		expect(await snapshot(element)).toMatchObject({ _tag: 'Err', error: { kind: 'invalid-state' } });
		await ready(element);
		expect(await snapshot(element, { quality: 2 })).toMatchObject({ _tag: 'Err', error: { kind: 'invalid-input' } });
		expect(await record(element, { duration: 0 })).toMatchObject({ _tag: 'Err', error: { kind: 'invalid-input' } });
		expect(await record(element, { duration: 100, format: 'mp4', codec: 'vp8' })).toMatchObject({
			_tag: 'Err',
			error: { kind: 'invalid-input' },
		});
	});

	it('records an exact loop offline as WebM, stepping the clock at the given fps', async () => {
		if (!(await supports('vp09.00.10.08'))) return;
		const element = mount(mode, (element) => {
			element.fragmentShader = CLOCKED;
			element.functions = { f_eachFrame: clock };
		});
		await ready(element);
		const progress: number[] = [];

		const blob = await unwrap(
			record(element, { duration: 1000, fps: 4, onProgress: ({ frame, total }) => progress.push(frame / total) })
		);
		expect(blob.type).toBe('video/webm');
		const blocks = webmBlocks(await bytesOf(blob));
		expect(blocks.map(({ time }) => time)).toEqual([0, 250, 500, 750]);
		expect(blocks[0].key).toBe(true);
		await vi.waitFor(() => expect(progress).toEqual([0.25, 0.5, 0.75, 1]));

		const video = await loadVideo(blob);
		expect(video.videoWidth % 2).toBe(0);
		expect(video.duration).toBeCloseTo(1, 1);
		// Frame k is rendered at timeElapsed = 250k ms, so red = k / 4.
		const reds = (await decodePixels('vp09.00.10.08', blocks)).map(([red]) => red);
		[0, 64, 128, 191].forEach((red, k) => expect(Math.abs(reds[k] - red)).toBeLessThan(16));
	});

	it('records MP4 with H.264', async () => {
		if (!(await supports('avc1.42001f'))) return;
		const element = mount(mode, (element) => (element.fragmentShader = RED));
		await ready(element);

		const blob = await unwrap(record(element, { duration: 500, fps: 10, format: 'mp4' }));
		expect(blob.type).toBe('video/mp4');
		const bytes = await bytesOf(blob);
		expect(new TextDecoder().decode(bytes.subarray(4, 8))).toBe('ftyp');
		const table = (box: string) => {
			const body = mp4Box(bytes, ['moov', 'trak', 'mdia', 'minf', 'stbl', box]);
			const view = new DataView(body.buffer, body.byteOffset);
			return (i: number) => view.getUint32(4 + 4 * i);
		};
		const sizes = table('stsz');
		expect(sizes(1)).toBe(5);
		const keys = table('stss');
		expect(keys(1)).toBe(1);
		let offset = table('stco')(1);
		const samples = Array.from({ length: 5 }, (_, i) => {
			const data = bytes.subarray(offset, (offset += sizes(2 + i)));
			return { time: i * 100, key: i === 0, data };
		});
		const pixels = await decodePixels('avc1.42001f', samples, findBox(bytes, 'avcC'));
		pixels.forEach(([r, g, b]) => {
			expect(r).toBeGreaterThan(230);
			expect(g + b).toBeLessThan(40);
		});

		const video = await loadVideo(blob);
		expect(video.duration).toBeCloseTo(0.5, 1);
	});

	it('records in real time', async () => {
		if (!(await supports('vp09.00.10.08'))) return;
		const element = mount(mode, (element) => {
			element.fragmentShader = CLOCKED;
			element.functions = { f_eachFrame: clock };
		});
		await ready(element);

		const blob = await unwrap(record(element, { duration: 400, fps: 30, mode: 'realtime' }));
		const blocks = webmBlocks(await bytesOf(blob)).map(({ time }) => time);
		expect(blocks[0]).toBe(0);
		expect(blocks.length).toBeGreaterThan(1);
		expect(blocks.every((time, i) => i === 0 || time > blocks[i - 1])).toBe(true);
		// Block times are rounded to milliseconds.
		expect(blocks[blocks.length - 1]).toBeLessThanOrEqual(400);
		await loadVideo(blob);
	});

	it('aborts through the signal and when the element disconnects', async () => {
		if (!(await supports('vp09.00.10.08'))) return;
		const element = mount(mode, (element) => (element.fragmentShader = RED));
		await ready(element);

		const controller = new AbortController();
		const aborted = record(element, { duration: 60_000, fps: 30, signal: controller.signal, onProgress: () => controller.abort() });
		expect(await aborted).toMatchObject({ _tag: 'Err', error: { kind: 'aborted' } });

		const realtime = record(element, { duration: 60_000, mode: 'realtime' });
		element.remove();
		expect(await realtime).toMatchObject({ _tag: 'Err', error: { kind: 'aborted' } });
	});
});

describe('capture support', () => {
	it('captures a session directly and rejects other targets', async () => {
		const session = getOrThrow(createRuntime({ mode: 'main-thread' }).connect(document.createElement('canvas')));
		cleanups.push(() => void session.destroy());
		await unwrap(session.setVertexShader(DEFAULT_VS_SHADER));
		await unwrap(session.setFragmentShaders([RED]));
		await unwrap(session.setupWholeScreenQuad());
		const bitmap = await createImageBitmap(await unwrap(snapshot(session)));
		expect(await pixelOf(bitmap, bitmap.width, bitmap.height)).toEqual([255, 0, 0, 255]);
		expect(await snapshot(document.createElement('div') as never)).toMatchObject({ _tag: 'Err', error: { kind: 'invalid-input' } });
	});

	it('reports unsupported without WebCodecs', async () => {
		const element = mount('main-thread', (element) => (element.fragmentShader = RED));
		await ready(element);
		vi.stubGlobal('VideoEncoder', undefined);
		cleanups.push(() => vi.unstubAllGlobals());
		expect(await record(element, { duration: 100 })).toMatchObject({ _tag: 'Err', error: { kind: 'unsupported' } });
	});

	it('gives React refs the element', async () => {
		const container = document.createElement('div');
		container.style.cssText = 'width: 32px; height: 32px';
		document.body.appendChild(container);
		const root = createRoot(container);
		cleanups.push(() => (root.unmount(), container.remove()));
		const ref = createRef<OffscreenWebGLElement>();
		root.render(createElement(OffscreenWebGL, { ref, fragmentShader: RED }));
		await vi.waitFor(() => expect(ref.current).toBeInstanceOf(HTMLElement));
		await ready(ref.current!);
		expect((await unwrap(snapshot(ref.current!))).type).toBe('image/png');
	});
});
