import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import { rollup } from 'rollup';
import { rolldown } from 'rolldown';
import { build } from 'esbuild';
import webpack from 'webpack';
import { build as viteBuild, createServer, preview } from 'vite';
import { offscreenWebGL as vitePlugin } from '@offscreen-webgl/core/vite';
import { offscreenWebGL as rollupPlugin } from '@offscreen-webgl/core/rollup';
import { offscreenWebGL as rolldownPlugin } from '@offscreen-webgl/core/rolldown';
import { offscreenWebGL as esbuildPlugin } from '@offscreen-webgl/core/esbuild';

const root = fileURLToPath(new URL('.', import.meta.url));
const input = join(root, 'main.js');
const dir = join(root, 'node_modules/.dist');
const filename = 'scripts/app.js';

async function bundle(create, plugins) {
	const result = await create({ input, plugins });
	try {
		await result.write({ dir, format: 'es', entryFileNames: filename });
	} finally {
		await result.close();
	}
}

const esbuild = (format) =>
	build({
		entryPoints: [input],
		bundle: true,
		format,
		outfile: join(dir, filename),
		assetNames: 'assets/[name]-[hash]',
		plugins: [esbuildPlugin()],
	});

const viteOptions = { root, configFile: false, plugins: [vitePlugin()], logLevel: 'error' };
const builds = {
	vite: () => viteBuild({ ...viteOptions, build: { outDir: dir } }),
	rollup: () => bundle(rollup, [nodeResolve({ browser: true }), rollupPlugin()]),
	rolldown: () => bundle(rolldown, [rolldownPlugin()]),
	esbuild: () => esbuild('esm'),
	'esbuild-iife': () => esbuild('iife'),
	webpack: () =>
		new Promise((resolve, reject) => {
			webpack(
				{
					mode: 'production',
					context: root,
					entry: input,
					output: { path: dir, filename },
					module: { rules: [{ test: /\.glsl$/i, type: 'asset/source' }] },
				},
				(error, stats) => {
					if (error) reject(error);
					else if (stats.hasErrors()) reject(new Error(stats.toString('errors-only')));
					else resolve();
				}
			);
		}),
};

export async function checkBundlers(checkPage) {
	const dev = await createServer(viteOptions);
	await dev.listen();
	try {
		await checkPage('vite 8 dev', dev.resolvedUrls.local[0]);
	} finally {
		await dev.close();
	}
	for (const [name, compile] of Object.entries(builds)) {
		await rm(dir, { recursive: true, force: true });
		await mkdir(dir, { recursive: true });
		await compile();
		const type = name === 'esbuild-iife' ? '' : 'type="module"';
		if (name !== 'vite')
			await writeFile(
				join(dir, 'index.html'),
				`<!doctype html><link rel="icon" href="data:,"><body><script ${type} src="./${filename}"></script>`
			);
		const server = await preview({ root, configFile: false, build: { outDir: dir }, preview: { port: 0 } });
		try {
			await checkPage(name, server.resolvedUrls.local[0]);
		} finally {
			await server.close();
		}
	}
}
