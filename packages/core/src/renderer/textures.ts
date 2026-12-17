import type { GL, UniformSlot } from './webgl';
import { OffscreenWebGLError } from '../errors';

export type TextureFrame = ImageBitmap | VideoFrame;

export function createTextures(gl: GL) {
	const entries = new Map<string, { handle: WebGLTexture; width: number; height: number; unit: number }>();
	let limit: number | undefined;
	function upload(name: string, frame: TextureFrame | null) {
		let entry = entries.get(name);
		if (!frame) {
			if (entry) gl.deleteTexture(entry.handle);
			entries.delete(name);
			return;
		}
		const width = 'displayWidth' in frame ? frame.displayWidth : frame.width;
		const height = 'displayHeight' in frame ? frame.displayHeight : frame.height;
		if (!entry) {
			// Unit zero carries the previous pass.
			const used = new Set(Array.from(entries.values(), (e) => e.unit));
			let unit = 1;
			while (used.has(unit)) unit++;
			limit ??= gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) as number;
			if (unit >= limit) throw new OffscreenWebGLError('invalid-input', 'No texture units available');
			const handle = gl.createTexture();
			if (!handle) throw new OffscreenWebGLError('invalid-state', 'Could not allocate texture');
			entry = { handle, width: 0, height: 0, unit };
			entries.set(name, entry);
			gl.bindTexture(gl.TEXTURE_2D, handle);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		} else gl.bindTexture(gl.TEXTURE_2D, entry.handle);
		if (entry.width === width && entry.height === height) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, frame);
		else {
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
			entry.width = width;
			entry.height = height;
		}
	}
	return {
		upload,
		bind(slots: Map<string, UniformSlot>) {
			if (entries.size)
				entries.forEach((entry, name) => {
					const slot = slots.get(name);
					if (slot?.type !== gl.SAMPLER_2D || slot.isArray) return;
					gl.activeTexture(gl.TEXTURE0 + entry.unit);
					gl.bindTexture(gl.TEXTURE_2D, entry.handle);
					gl.uniform1i(slot.location, entry.unit);
				});
			gl.activeTexture(gl.TEXTURE0);
		},
		clear(lost: boolean) {
			if (!lost) entries.forEach((e) => gl.deleteTexture(e.handle));
			entries.clear();
		},
	};
}
