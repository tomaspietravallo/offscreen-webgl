import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { workerURL } from './shared.js';

const entry = fileURLToPath(new URL('../dist/index.es.js', import.meta.url));
const worker = fileURLToPath(new URL('../dist/worker.js', import.meta.url));

/** @returns {import('esbuild').Plugin} */
export function offscreenWebGL() {
	return {
		name: 'offscreen-webgl',
		setup(build) {
			const options = build.initialOptions;
			options.loader = { '.glsl': 'text', ...options.loader };
			build.onLoad({ filter: /index\.es\.js$/ }, async ({ path }) => {
				if (path !== entry) return;
				const source = await readFile(path, 'utf8');
				if (!workerURL.test(source)) throw new Error('Could not locate the Offscreen WebGL worker URL');
				// Resolve relative to the bundle even when the page is in a different directory.
				const base = options.format === 'esm' ? 'import.meta.url' : '(document.currentScript?.src ?? document.baseURI)';
				return {
					contents: `import workerFile from "offscreen-webgl:worker";
const workerBase = typeof document !== "undefined" && ${base};
${source.replace(workerURL, 'new URL(workerFile, workerBase)')}`,
				};
			});
			build.onResolve({ filter: /^offscreen-webgl:worker$/ }, () => ({ path: worker, namespace: 'offscreen-webgl' }));
			build.onLoad({ filter: /.*/, namespace: 'offscreen-webgl' }, async () => ({
				contents: await readFile(worker),
				loader: 'file',
				watchFiles: [worker],
			}));
		},
	};
}
