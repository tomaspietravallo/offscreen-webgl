import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

// Each framework renders `src/<name>-server.*` on the server, then hydrates the markup in the browser.
const frameworks = {
	vue: { ext: 'ts', plugin: async () => (await import('@vitejs/plugin-vue')).default() },
	svelte: { ext: 'ts', plugin: async () => (await import('@sveltejs/vite-plugin-svelte')).svelte(), noExternal: true },
	solid: { ext: 'tsx', plugin: async () => (await import('@solidjs/vite-plugin')).default({ ssr: true }) },
};

const name = process.argv[2];
await (name === 'angular' ? checkAngular() : buildApp(frameworks[name]));

async function buildApp({ ext, plugin, noExternal }) {
	const options = { configFile: false, plugins: [await plugin()], logLevel: 'error' };
	const ssrDir = 'node_modules/.adapter-ssr';
	const outDir = 'node_modules/.adapter-output';

	await build({
		...options,
		ssr: { noExternal: noExternal ? [`@offscreen-webgl/${name}`] : [] },
		build: { ssr: `src/${name}-server.${ext}`, outDir: ssrDir, emptyOutDir: true },
	});
	const { markup, head = '' } = await import(pathToFileURL(resolve(ssrDir, `${name}-server.js`)).href);
	assert.match(markup, /<div[^>]*width:\s*100%/);
	assert.doesNotMatch(markup, /<canvas|<offscreen-webgl/);

	// Keep the consumer's source untouched. Place generated HTML beside its production bundle.
	// Development mode keeps the element's error logging on, so a handled error that is still logged fails.
	await build({
		...options,
		define: { 'process.env.NODE_ENV': JSON.stringify('development') },
		build: {
			outDir,
			emptyOutDir: true,
			rollupOptions: { input: `src/${name}-client.${ext}`, output: { entryFileNames: 'app.js' } },
		},
	});
	const html = (await readFile('index.html', 'utf8'))
		.replace('</head>', `${head}</head>`)
		.replace('<div id="root"></div>', `<div id="root">${markup}</div>`)
		.replace('<!-- adapter-entry -->', '<script type="module" src="/app.js"></script>');
	await writeFile(resolve(outDir, 'index.html'), html);
}

/** Angular is checked with the CLI build. Here the partial package must also import in Node. */
async function checkAngular() {
	// The Angular linker normally processes the partial package at build time.
	// Load the compiler facade for a direct Node import of the same entry.
	await import('@angular/compiler');
	assert.equal(typeof (await import('@offscreen-webgl/angular')).OffscreenWebGL, 'function');
}
