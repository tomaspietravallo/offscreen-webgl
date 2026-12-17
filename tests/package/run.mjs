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
import { adapters, checkAdapter, fixture as adapterFixture } from './adapters/run.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const fixture = resolve(root, 'tests/package/fixture');
const packages = ['core', 'react'];
const installed = (name, target = fixture) => resolve(target, 'node_modules/@offscreen-webgl', name);
const cacheDir = resolve(fixture, 'node_modules/.vite');
const DEV_MARKER = 'data-offscreen-webgl-stats';
const expected = [
	[255, 0, 0, 255],
	[0, 0, 255, 255],
];

const STRICT_CSP = "script-src 'self'; worker-src 'self'";

const cases = {
	bundlers: async () => {
		const target = resolve(root, 'tests/package/bundlers');
		execFileSync('npm', ['install', '--no-package-lock'], { cwd: target, stdio: 'inherit' });
		await install(['core'], target);
		const { checkBundlers } = await import('./bundlers/run.mjs');
		await checkBundlers(checkPage);
	},
	'client-esm': async () => {
		const { offscreenWebGL } = await import(
			pathToFileURL(createRequire(join(fixture, 'package.json')).resolve('@offscreen-webgl/core/vite')).href
		);
		const dev = await createServer({
			root: fixture,
			cacheDir,
			logLevel: 'error',
			plugins: [offscreenWebGL()],
			optimizeDeps: { force: true },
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
			await build({ plugins: [offscreenWebGL()], root: fixture, cacheDir, logLevel: 'error', build: { outDir, emptyOutDir: true } });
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
		await serve(
			() => markup,
			script,
			'module',
			(url) => checkPage('custom element', url)
		);
	},
	'ssr-cjs': async () => {
		const server = createRequire(import.meta.url)(resolve(fixture, 'src/server.cjs'));
		assert.match(server.entry, /node_modules\/@offscreen-webgl\/react\/dist\/index\.cjs$/, 'Node must require the CommonJS entry');
		const script = await bundle('src/hydrate.cjs', 'iife', /node_modules\/@offscreen-webgl\/react\/dist\/index\.cjs$/);
		await serve(server.render, script, 'script', (url) => checkPage('server render + hydration', url));
	},
};

const allCases = [...Object.keys(cases), ...adapters, 'adapters'];
const requested = process.argv.length > 2 ? process.argv.slice(2) : [...Object.keys(cases), 'adapters'];
for (const name of requested) assert.ok(allCases.includes(name), `Unknown case ${name}. Expected one of: ${allCases.join(', ')}`);

const selected = [...new Set(requested.flatMap((name) => (name === 'adapters' ? adapters : [name])))];

if (selected.some((name) => name in cases)) {
	await install(packages, fixture);
	await checkDist();
}
const selectedAdapters = selected.filter((name) => adapters.includes(name));
if (selectedAdapters.length) {
	execFileSync('npm', ['install', '--no-package-lock'], { cwd: adapterFixture, stdio: 'inherit' });
	await install(['core', ...selectedAdapters], adapterFixture);
}

const browser = await chromium.launch({ channel: 'chromium', args: ['--enable-webgl', '--use-gl=angle', '--ignore-gpu-blocklist'] });
let current = '';
try {
	for (const name of selected) {
		current = name;
		if (name in cases) await cases[name]();
		else await checkAdapter(name, browser);
	}
} finally {
	await browser.close();
}

async function install(packages, target) {
	const packDir = await mkdtemp(join(tmpdir(), 'offscreen-webgl-pack-'));
	try {
		for (const name of packages) {
			execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', packDir], {
				cwd: resolve(root, 'packages', name),
				stdio: 'ignore',
			});
			const [filename] = (await readdir(packDir)).filter((file) => file.endsWith('.tgz') && file.includes(`-${name}-`));
			await rm(installed(name, target), { recursive: true, force: true });
			await mkdir(installed(name, target), { recursive: true });
			execFileSync('tar', ['-xzf', join(packDir, filename), '-C', installed(name, target), '--strip-components=1']);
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
		// esbuild does not bundle workers: serve the core's worker next to the bundle, as an app would.
		else if (request.url === '/worker.js')
			readFile(join(installed('core'), 'dist/worker.js')).then((worker) =>
				response.writeHead(200, { 'content-type': 'text/javascript', 'content-security-policy': STRICT_CSP }).end(worker)
			);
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
