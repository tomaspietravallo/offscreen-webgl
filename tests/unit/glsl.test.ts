import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'vite';
import { expect, it } from 'vitest';
import { offscreenWebGL } from '@offscreen-webgl/core/vite';

it('bundles a GLSL import as the original shader string', async () => {
	const entry = resolve('tests/vite/src/image.glsl');
	const result = await build({
		configFile: false,
		logLevel: 'silent',
		plugins: [offscreenWebGL()],
		build: { write: false, lib: { entry, formats: ['es'], fileName: 'image' } },
	});
	const [bundle] = Array.isArray(result) ? result : [result];
	if (!('output' in bundle)) throw new Error('Expected a build output');
	const module = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(bundle.output[0].code)}`);
	expect(module.default).toBe(await readFile(entry, 'utf8'));
});
