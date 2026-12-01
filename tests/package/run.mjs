import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer as createHttpServer } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { build as esbuild } from 'esbuild';
import { chromium } from 'playwright';
import { build, createServer, preview } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const fixture = resolve(root, 'tests/package/fixture');
const packages = ['core', 'react'];
const installed = (name) => resolve(fixture, 'node_modules/@offscreen-webgl', name);
const cacheDir = resolve(fixture, 'node_modules/.vite');
const DEV_MARKER = 'data-offscreen-webgl-stats';
const expected = [
	[255, 0, 0, 255],
	[0, 0, 255, 255],
];

const STRICT_CSP = "script-src 'self'; worker-src 'self'";
/** Strings only the capture module contains (the WebM codec id and the MP4 decoder config box). */
const CAPTURE_MARKER = /V_VP9|avcC/;

const cases = {
	'client-esm': async () => {
		// Pre-bundling moves the core away from its worker.js, so Vite apps exclude it (see the README).
		const dev = await createServer({
			root: fixture,
			cacheDir,
			logLevel: 'error',
			optimizeDeps: { force: true, exclude: ['@offscreen-webgl/core'] },
			server: { port: 0 },
		});
		await dev.listen();
		try {
			await checkPage('vite dev', dev.resolvedUrls.local[0]);
			const optimized = dev.environments.client.depsOptimizer.metadata.optimized['@offscreen-webgl/react'];
			assert.match(
				optimized?.src ?? '',
				/node_modules\/@offscreen-webgl\/react\/dist\/index\.es\.js$/,
				'Vite must bundle the ES module entry'
			);
		} finally {
			await dev.close();
		}
		const outDir = resolve(fixture, 'node_modules/.dist');
		// The dev server above sets NODE_ENV=development for this process; build for production explicitly.
		const nodeEnv = process.env.NODE_ENV;
		process.env.NODE_ENV = 'production';
		try {
			await build({ root: fixture, cacheDir, logLevel: 'error', build: { outDir, emptyOutDir: true } });
		} finally {
			process.env.NODE_ENV = nodeEnv;
		}
		await assertNoDevCode(outDir, 'vite build');
		const server = await preview({ root: fixture, cacheDir, logLevel: 'error', build: { outDir }, preview: { port: 0 } });
		try {
			await checkPage('vite build', server.resolvedUrls.local[0]);
		} finally {
			await server.close();
		}
	},
	'client-cjs': async () => {
		const script = await bundle('src/client.cjs', 'iife', /node_modules\/@offscreen-webgl\/react\/dist\/index\.cjs$/);
		await serve(
			() => '',
			script,
			'script',
			(url) => checkPage('client bundle', url)
		);
	},
	'ssr-esm': async () => {
		const server = await import(pathToFileURL(resolve(fixture, 'src/server.js')).href);
		assert.match(server.entry, /node_modules\/@offscreen-webgl\/react\/dist\/index\.es\.js$/, 'Node must import the ES module entry');
		const script = await bundle('src/hydrate.js', 'esm', /node_modules\/@offscreen-webgl\/react\/dist\/index\.es\.js$/);
		await serve(server.render, script, 'module', (url) => checkPage('server render + hydration', url));
	},
	'element-esm': async () => {
		const { markup } = await import(pathToFileURL(resolve(fixture, 'src/element.js')).href);
		for (const env of ['development', 'production']) {
			const minified = await bundle('src/element-client.js', 'esm', /@offscreen-webgl\/core\/dist\/index\.es\.js$/, {
				env,
				minify: true,
			});
			assert.equal(
				minified.includes(DEV_MARKER),
				env === 'development',
				`the ${env} bundle must ${env === 'development' ? 'include' : 'drop'} the stats overlay`
			);
		}
		const script = await bundle('src/element-client.js', 'esm', /node_modules\/@offscreen-webgl\/core\/dist\/index\.es\.js$/);
		assert.doesNotMatch(script, CAPTURE_MARKER, 'apps that do not import @offscreen-webgl/core/capture must not bundle it');
		await serve(
			() => markup,
			script,
			'module',
			(url) => checkPage('custom element', url)
		);
	},
	// Vite builds workers as IIFE by default: the worker must not need code splitting, and its capture
	// module must be copied as an asset.
	'capture-vite': async () => {
		const outDir = resolve(fixture, 'node_modules/.dist-capture');
		await build({
			root: fixture,
			cacheDir,
			logLevel: 'error',
			build: { outDir, emptyOutDir: true, rollupOptions: { input: resolve(fixture, 'capture.html') } },
		});
		const server = await preview({ root: fixture, cacheDir, logLevel: 'error', build: { outDir }, preview: { port: 0 } });
		try {
			await checkCapture(new URL('capture.html', server.resolvedUrls.local[0]).href);
		} finally {
			await server.close();
		}
	},
	'capture-esm': async () => {
		const { markup } = await import(pathToFileURL(resolve(fixture, 'src/element.js')).href);
		const script = await bundle('src/capture-client.js', 'esm', /node_modules\/@offscreen-webgl\/core\/dist\/capture\.es\.js$/);
		await serve(
			() => markup,
			script,
			'module',
			(url) => checkCapture(url)
		);
	},
	'ssr-cjs': async () => {
		const server = createRequire(import.meta.url)(resolve(fixture, 'src/server.cjs'));
		assert.match(server.entry, /node_modules\/@offscreen-webgl\/react\/dist\/index\.cjs$/, 'Node must require the CommonJS entry');
		const script = await bundle('src/hydrate.cjs', 'iife', /node_modules\/@offscreen-webgl\/react\/dist\/index\.cjs$/);
		await serve(server.render, script, 'script', (url) => checkPage('server render + hydration', url));
	},
};

const selected = process.argv.slice(2);
for (const name of selected) assert.ok(name in cases, `Unknown case ${name}. Expected one of: ${Object.keys(cases).join(', ')}`);

await install();
await checkDist();

const browser = await chromium.launch({ channel: 'chromium', args: ['--enable-webgl', '--use-gl=angle', '--ignore-gpu-blocklist'] });
let current = '';
try {
	for (const name of selected.length ? selected : Object.keys(cases)) {
		current = name;
		await cases[name]();
	}
} finally {
	await browser.close();
}

async function install() {
	const packDir = await mkdtemp(join(tmpdir(), 'offscreen-webgl-pack-'));
	try {
		for (const name of packages) {
			execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', packDir], {
				cwd: resolve(root, 'packages', name),
				stdio: 'ignore',
			});
			const [filename] = (await readdir(packDir)).filter((file) => file.endsWith('.tgz') && file.includes(`-${name}-`));
			await rm(installed(name), { recursive: true, force: true });
			await mkdir(installed(name), { recursive: true });
			execFileSync('tar', ['-xzf', join(packDir, filename), '-C', installed(name), '--strip-components=1']);
		}
	} finally {
		await rm(packDir, { recursive: true, force: true });
	}
}

async function checkDist() {
	for (const name of packages) {
		const dist = join(installed(name), 'dist');
		for (const file of (await readdir(dist)).filter((file) => /\.(c|m)?js$/.test(file))) {
			const source = await readFile(join(dist, file), 'utf8');
			const label = `@offscreen-webgl/${name}/dist/${file}`;
			assert.doesNotMatch(source, /__CLIENT_INTERNALS_DO_NOT_USE|__SECRET_INTERNALS_DO_NOT_USE/, `${label} must not bundle React`);
			assert.doesNotMatch(source, /["'`]\/assets\//, `${label} must not reference root-relative assets`);
			if (name === 'react') {
				assert.doesNotMatch(
					source,
					/transferControlToOffscreen|createWorkerHost/,
					`${label} must import the core instead of bundling it`
				);
				assert.match(source, /@offscreen-webgl\/core/, `${label} must import @offscreen-webgl/core`);
			}
		}
	}
}

async function assertNoDevCode(dir, label) {
	const files = (await readdir(dir, { recursive: true })).filter((file) => file.endsWith('.js'));
	for (const file of files) {
		const source = await readFile(join(dir, file), 'utf8');
		assert.ok(!source.includes(DEV_MARKER), `${label}: production output ${file} must not include the stats overlay`);
	}
}

async function bundle(entry, format, expectedEntry, { env = 'development', minify = false } = {}) {
	const result = await esbuild({
		absWorkingDir: fixture,
		entryPoints: [entry],
		bundle: true,
		format,
		platform: 'browser',
		write: false,
		metafile: true,
		logLevel: 'silent',
		define: { 'process.env.NODE_ENV': JSON.stringify(env) },
		minify,
		// Resolve like a consumer: ignore the repository tsconfig, whose paths map the core to its source.
		tsconfigRaw: '{}',
	});
	assert.ok(
		Object.keys(result.metafile.inputs).some((input) => expectedEntry.test(input)),
		`${entry} must bundle the entry matching ${expectedEntry}`
	);
	const fromSource = Object.keys(result.metafile.inputs).filter((input) => !input.includes('node_modules') && !input.startsWith('src/'));
	assert.deepEqual(fromSource, [], `${entry} must use the installed packages, not repository files`);
	return result.outputFiles[0].text;
}

async function serve(render, script, type, run) {
	const html = render();
	if (html) assert.equal(html.match(/<canvas/g)?.length, 3, 'Server render must include three canvases');
	const page = `<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"></head><body><div id="root">${html}</div><script ${type === 'module' ? 'type="module" ' : ''}src="/app.js"></script></body></html>`;
	const server = createHttpServer((request, response) => {
		if (request.url === '/app.js') response.writeHead(200, { 'content-type': 'text/javascript' }).end(script);
		// esbuild does not bundle workers: serve the core's worker files next to the bundle, as an app would.
		else if (/^\/worker(-capture)?\.js$/.test(request.url))
			readFile(join(installed('core'), 'dist', request.url)).then((worker) =>
				response.writeHead(200, { 'content-type': 'text/javascript' }).end(worker)
			);
		// No `blob:`, `data:` or `unsafe-eval`: the worker must load as a same-origin file.
		else if (request.url === '/')
			response.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': STRICT_CSP }).end(page);
		else response.writeHead(404).end();
	});
	await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
	try {
		await run(`http://127.0.0.1:${server.address().port}/`);
	} finally {
		await new Promise((closed) => server.close(closed));
	}
}

/** The capture fixture records in the worker, which loads its capture chunk on demand. */
async function checkCapture(url) {
	const page = await browser.newPage();
	const problems = [];
	const requests = [];
	page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
	page.on('console', (message) => message.type() === 'error' && problems.push(`console error: ${message.text()}`));
	page.on('requestfailed', (request) => problems.push(`request failed: ${request.url()}`));
	page.on('requestfinished', (request) => requests.push(new URL(request.url()).pathname));
	try {
		await page.goto(url);
		const capture = await page.waitForFunction(() => document.body.dataset.capture, null, { timeout: 15000 });
		assert.deepEqual(problems, [], `${current}: ${problems.join('\n')}`);
		assert.deepEqual(JSON.parse(await capture.jsonValue()), ['image/png', 'video/webm'], `${current}: capture results`);
		assert.ok(
			requests.some((path) => /\/worker-capture[-\w]*\.js$/.test(path)),
			`${current}: the worker must load its capture module (requested ${requests.join(', ')})`
		);
		console.log(`${current}: ok`);
	} finally {
		await page.close();
	}
}

async function checkPage(mode, url) {
	const label = `${current} (${mode})`;
	const page = await browser.newPage();
	const problems = [];
	page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
	page.on('console', (message) => message.type() === 'error' && problems.push(`console error: ${message.text()}`));
	page.on('requestfailed', (request) => problems.push(`request failed: ${request.url()}`));
	page.on('response', (response) => response.status() >= 400 && problems.push(`HTTP ${response.status()}: ${response.url()}`));
	// The page must render in the worker, not in the main-thread fallback.
	const workers = [];
	page.on('worker', (worker) => workers.push(worker.url()));
	try {
		await page.goto(url);
		const readPixels = () =>
			page.evaluate(() =>
				[...document.querySelectorAll('canvas')].map((canvas) => {
					if (canvas.dataset.ready !== 'true') return null;
					const copy = document.createElement('canvas');
					copy.width = canvas.width;
					copy.height = canvas.height;
					const context = copy.getContext('2d');
					context.drawImage(canvas, 0, 0);
					return Array.from(context.getImageData(1, 1, 1, 1).data);
				})
			);
		let pixels = await readPixels();
		for (const deadline = Date.now() + 15000; Date.now() < deadline; pixels = await readPixels()) {
			if (pixels.length === 3 && pixels[2] && JSON.stringify(pixels.slice(0, 2)) === JSON.stringify(expected)) break;
			await new Promise((wait) => setTimeout(wait, 100));
		}
		assert.deepEqual(problems, [], `${label}: ${problems.join('\n')}`);
		assert.equal(pixels.length, 3, `${label}: rendered canvases`);
		assert.equal(workers.length, 1, `${label}: one rendering worker (got ${workers.join(', ') || 'none'})`);
		assert.ok(pixels[2], `${label}: default shader canvas ready`);
		assert.deepEqual(pixels.slice(0, 2), expected, `${label}: rendered pixels`);
		console.log(`${label}: ok`);
	} finally {
		await page.close();
	}
}
