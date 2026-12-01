import { defineConfig } from 'vite';

/**
 * The worker's capture module, as one self-contained ES module next to worker.js. The worker loads
 * it by URL on first use, so worker.js needs no code splitting and apps' bundlers (which build
 * workers as IIFE by default) copy it as an asset.
 */
export default defineConfig({
	build: {
		lib: { entry: './src/capture/capture.ts', formats: ['es'], fileName: () => 'worker-capture.js' },
		sourcemap: true,
		emptyOutDir: false,
	},
});
