import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

export const fixture = dirname(fileURLToPath(import.meta.url));
export const adapters = ['vue', 'svelte', 'solid', 'angular'];

export async function checkAdapter(name, browser) {
	const run = (...args) =>
		execFileSync(process.execPath, args, { cwd: fixture, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production' } });
	run('build.mjs', name);
	run('types.mjs', name);
	if (name === 'angular') run('node_modules/@angular/cli/bin/ng.js', 'build');
	const outDir = name === 'angular' ? 'node_modules/.angular-output/browser' : 'node_modules/.adapter-output';
	const server = await preview({
		root: fixture,
		configFile: false,
		logLevel: 'error',
		build: { outDir: resolve(fixture, outDir) },
		preview: { port: 0 },
	});
	const page = await browser.newPage();
	const errors = [];
	const workers = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('console', (message) => ['error', 'warning'].includes(message.type()) && errors.push(message.text()));
	page.on('worker', (worker) => workers.push(worker.url()));
	// Keep the server-rendered host from before any module script runs, to check hydration reuses it.
	await page.addInitScript(() =>
		document.addEventListener('readystatechange', () => {
			if (document.readyState === 'interactive') window.__ssrHost = document.querySelector('#root > div');
		})
	);
	try {
		await page.goto(server.resolvedUrls.local[0]);
		await page.waitForSelector('body[data-adapter-ready="true"] canvas');
		if (name !== 'angular') {
			const hydrated = await page.evaluate(
				() => !!window.__ssrHost && document.querySelector('offscreen-webgl')?.parentElement === window.__ssrHost
			);
			assert.ok(hydrated, `${name}: the element was not mounted in the server-rendered host`);
		}
		const canvas = page.locator('offscreen-webgl > canvas');
		const element = await page.locator('offscreen-webgl').elementHandle();
		const expectPixel = (expected) =>
			page.waitForFunction((rgba) => {
				const canvas = document.querySelector('offscreen-webgl > canvas');
				if (!canvas || canvas.dataset.ready !== 'true') return false;
				const copy = document.createElement('canvas');
				copy.width = copy.height = 1;
				const context = copy.getContext('2d');
				context.drawImage(canvas, 0, 0, 1, 1);
				return context.getImageData(0, 0, 1, 1).data.every((value, index) => value === rgba[index]);
			}, expected);
		const dispatch = (name) => page.evaluate((event) => document.dispatchEvent(new Event(event)), name);

		await expectPixel([255, 0, 0, 255]);
		await dispatch('copy');
		await expectPixel([255, 255, 0, 255]);
		await dispatch('cut');
		await expectPixel([0, 0, 255, 255]);
		await dispatch('paste');
		await expectPixel([0, 255, 0, 255]);
		await dispatch('keydown');
		await page.waitForSelector('body[data-adapter-error="compile"]');
		await dispatch('keyup');
		await canvas.waitFor({ state: 'detached' });
		await page.waitForFunction((node) => !node.isConnected && node.dataset.ready === 'false', element);
		assert.equal(workers.length, 1, `${name}: worker URLs: ${workers.join(', ')}`);
		assert.deepEqual(errors, [], `${name}: browser errors`);
		console.log(`${name}: packed package, server check, and browser rendering passed`);
	} finally {
		await page.close();
		await server.close();
	}
}
