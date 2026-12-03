import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

const name = process.argv[2];
if (name === 'angular') {
	// The Angular linker normally processes the partial package at build time.
	// Load the compiler facade for a direct Node import of the same entry.
	await import('@angular/compiler');
	assert.equal(typeof (await import('@offscreen-webgl/angular')).OffscreenWebGL, 'function');
} else {
	const plugins = [];
	if (name === 'vue') {
		const { default: vue } = await import('@vitejs/plugin-vue');
		plugins.push(vue());
	} else if (name === 'svelte') {
		const { svelte } = await import('@sveltejs/vite-plugin-svelte');
		plugins.push(svelte());
	} else if (name === 'solid') {
		const { default: solid } = await import('@solidjs/vite-plugin');
		plugins.push(solid());
	}

	const outDir = 'node_modules/.adapter-output';
	const options = { configFile: false, plugins, logLevel: 'error' };
	let markup = '';
	if (name === 'solid') {
		const { renderToString } = await import('@solidjs/web');
		const { OffscreenWebGL } = await import('@offscreen-webgl/solid');
		assert.match(
			renderToString(() => OffscreenWebGL({ fragmentShader: '' })),
			/<div[^>]*width:100%/
		);
	} else {
		await build({
			...options,
			ssr: { noExternal: ['@offscreen-webgl/svelte'] },
			build: { ssr: `src/${name}-server.ts`, outDir: 'node_modules/.adapter-ssr', emptyOutDir: true },
		});
		({ markup } = await import(pathToFileURL(resolve(`node_modules/.adapter-ssr/${name}-server.js`)).href));
		assert.match(markup, /<div[^>]*width:\s*100%/);
		assert.doesNotMatch(markup, /<canvas|<offscreen-webgl/);
	}

	// Keep the consumer's source untouched. Place generated HTML beside its production bundle.
	await build({
		...options,
		build: {
			outDir,
			emptyOutDir: true,
			rollupOptions: {
				input: `src/${name}-client.${name === 'solid' ? 'tsx' : 'ts'}`,
				output: { entryFileNames: 'app.js' },
			},
		},
	});
	const html = (await readFile('index.html', 'utf8'))
		.replace('<div id="root"></div>', `<div id="root">${markup}</div>`)
		.replace('<!-- adapter-entry -->', '<script type="module" src="/app.js"></script>');
	await writeFile(resolve(outDir, 'index.html'), html);
}
