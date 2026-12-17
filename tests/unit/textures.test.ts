import { expect, it, vi } from 'vitest';
import { createTextures } from '../../packages/core/src/renderer/textures';
import type { GL } from '../../packages/core/src/renderer/webgl';

it('allocates storage only on the first frame or a resolution change', () => {
	const gl = {
		getParameter: vi.fn(() => 8),
		createTexture: vi.fn(() => ({})),
		bindTexture: vi.fn(),
		texParameteri: vi.fn(),
		texImage2D: vi.fn(),
		texSubImage2D: vi.fn(),
		deleteTexture: vi.fn(),
	};
	const textures = createTextures(gl as unknown as GL);
	const frame = { displayWidth: 1280, displayHeight: 720 } as VideoFrame;
	textures.upload('camera', frame);
	for (let i = 0; i < 60; i++) textures.upload('camera', frame);
	expect(gl.createTexture).toHaveBeenCalledTimes(1);
	expect(gl.getParameter).toHaveBeenCalledTimes(1);
	expect(gl.texImage2D).toHaveBeenCalledTimes(1);
	expect(gl.texSubImage2D).toHaveBeenCalledTimes(60);
	textures.upload('camera', { width: 640, height: 480 } as ImageBitmap);
	expect(gl.texImage2D).toHaveBeenCalledTimes(2);
	textures.upload('camera', null);
	textures.clear(false);
	expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
});
