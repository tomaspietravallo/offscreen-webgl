import { defineConfig, type Plugin } from 'vite';
import dts from 'vite-plugin-dts';

const VITE_WORKER_URL = /\/\* @vite-ignore \*\/(\s*)"" \+ new URL\("worker\.js", import\.meta\.url\)\.href/;
const NODE_FILE_URL = /require\("url"\)\.pathToFileURL\(([^()]*)\)\.href/g;

/**
 * Vite emits the worker URL in forms other tools cannot follow, so this rewrites them:
 * - ES: back to the standard `new Worker(new URL('./worker.js', import.meta.url))` pattern, so
 *   consumers' bundlers (Vite, webpack, Parcel) pick up `dist/worker.js`.
 * - CJS: Vite's `import.meta.url` stand-in requires Node's `url` module, which browser bundlers
 *   cannot resolve. That branch only runs without a DOM, where no worker is created.
 * This runs after every renderChunk hook, where Vite writes these URLs. Line breaks are kept, so
 * the source maps stay valid.
 */
const portableWorkerURL = (): Plugin => ({
	name: 'portable-worker-url',
	apply: 'build',
	generateBundle(options, bundle) {
		for (const chunk of Object.values(bundle)) {
			if (chunk.type !== 'chunk' || !chunk.code.includes('new Worker(')) continue;
			if (options.format === 'es') {
				if (!VITE_WORKER_URL.test(chunk.code)) this.error('The worker URL Vite emitted has an unexpected shape');
				chunk.code = chunk.code.replace(VITE_WORKER_URL, '$1"./worker.js"');
			} else chunk.code = chunk.code.replace(NODE_FILE_URL, '"file://"+$1');
		}
	},
});

export default defineConfig({
	// Relative, so the worker URL resolves next to the entry rather than at the site root.
	base: './',
	build: {
		lib: {
			entry: { index: './src/index.ts', capture: './src/capture/index.ts' },
			fileName: (format, name) => `${name}${format === 'cjs' ? '.cjs' : '.es.js'}`,
			formats: ['cjs', 'es'],
		},
		sourcemap: true,
		emptyOutDir: true,
	},
	// Makes the worker load the standalone worker-capture.js (see vite.worker-capture.config.ts).
	define: { 'import.meta.env.OFFSCREEN_WEBGL_LIBRARY': 'true' },
	worker: { format: 'es', rollupOptions: { output: { entryFileNames: 'worker.js' } } },
	plugins: [dts({ entryRoot: 'src' }), portableWorkerURL()],
});
