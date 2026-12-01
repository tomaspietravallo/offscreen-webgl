/**
 * Compares rendered pixels with reference PNGs in tests/visual/snapshots (stored with Git LFS).
 * Files are read and written through Vitest's server-side browser commands. With
 * UPDATE_SNAPSHOTS=1 the first variant of a scene writes its reference and later variants
 * are compared against it.
 */
import { commands } from '@vitest/browser/context';
import { expect, inject } from 'vitest';

declare module 'vitest' {
	export interface ProvidedContext {
		updateSnapshots: boolean;
	}
}

const SNAPSHOTS = 'tests/visual/snapshots';
const OUTPUT = 'tests/visual/output';
/** Maximum difference allowed in any channel of a pixel. */
const TOLERANCE = 2;

export interface Comparison {
	readonly mismatches: number;
	readonly diff: ImageData;
}

/** Counts pixels that differ by more than the tolerance in any channel; mismatches are red in the diff. */
export function compare(actual: ImageData, expected: ImageData): Comparison {
	const diff = new ImageData(expected.width, expected.height);
	let mismatches = 0;
	for (let i = 0; i < expected.data.length; i += 4) {
		let off = false;
		for (let c = 0; c < 4; c++) off ||= Math.abs(actual.data[i + c] - expected.data[i + c]) > TOLERANCE;
		const gray = (expected.data[i] + expected.data[i + 1] + expected.data[i + 2]) / 12 + 160;
		diff.data.set(off ? [255, 0, 0, 255] : [gray, gray, gray, 255], i);
		if (off) mismatches++;
	}
	return { mismatches, diff };
}

const toBase64 = (bytes: Uint8Array) => {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
};

const encode = async (image: ImageData): Promise<string> => {
	const canvas = new OffscreenCanvas(image.width, image.height);
	canvas.getContext('2d')!.putImageData(image, 0, 0);
	return toBase64(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()));
};

/** Reads the pixels of any drawable source, e.g. an output canvas or a decoded PNG. */
export function pixelsOf(source: CanvasImageSource, width: number, height: number): ImageData {
	const context = new OffscreenCanvas(width, height).getContext('2d')!;
	context.drawImage(source, 0, 0);
	return context.getImageData(0, 0, width, height);
}

const decode = async (path: string, base64: string): Promise<ImageData> => {
	const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
	if (new TextDecoder().decode(bytes.subarray(0, 32)).startsWith('version https://git-lfs')) {
		throw new Error(`${path} is a Git LFS pointer. Install Git LFS and run \`git lfs pull\`.`);
	}
	const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), {
		colorSpaceConversion: 'none',
		premultiplyAlpha: 'none',
	});
	return pixelsOf(bitmap, bitmap.width, bitmap.height);
};

const readReference = async (path: string): Promise<ImageData | null> => {
	const base64 = await commands.readFile(path, 'base64').catch(() => null);
	return base64 === null ? null : decode(path, base64);
};

/** One matcher per test file; it remembers which references it wrote in update mode. */
export function createSnapshotMatcher() {
	const written = new Set<string>();

	return async (scene: string, variant: string, actual: ImageData): Promise<void> => {
		const path = `${SNAPSHOTS}/${scene}.png`;
		if (inject('updateSnapshots') && !written.has(path)) {
			await commands.writeFile(path, await encode(actual), 'base64');
			written.add(path);
		}
		const expected = await readReference(path);
		if (!expected) throw new Error(`Missing reference ${path}. Run \`UPDATE_SNAPSHOTS=1 npm run test:visual\` to create it.`);

		const sameSize = actual.width === expected.width && actual.height === expected.height;
		const { mismatches, diff } = sameSize ? compare(actual, expected) : { mismatches: actual.width * actual.height, diff: null };
		if (mismatches === 0) return;

		const prefix = `${OUTPUT}/${scene}.${variant}`;
		await commands.writeFile(`${prefix}.actual.png`, await encode(actual), 'base64');
		if (diff) await commands.writeFile(`${prefix}.diff.png`, await encode(diff), 'base64');
		expect.fail(
			sameSize
				? `${scene} (${variant}): ${mismatches} of ${actual.width * actual.height} pixels differ by more than ${TOLERANCE}. See ${prefix}.{actual,diff}.png`
				: `${scene} (${variant}): rendered ${actual.width}x${actual.height}, reference is ${expected.width}x${expected.height}. See ${prefix}.actual.png`
		);
	};
}
