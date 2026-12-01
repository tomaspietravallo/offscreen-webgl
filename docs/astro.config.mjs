import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import mdx from '@astrojs/mdx';

export default defineConfig({
	site: 'https://tomaspietravallo.github.io',
	base: '/offscreen-webgl',
	integrations: [react(), mdx()],
	vite: {
		// The core's source loads its capture module with import() inside the worker.
		worker: { format: 'es' },
		resolve: {
			dedupe: ['react', 'react-dom'],
			alias: { '@offscreen-webgl/core': fileURLToPath(new URL('../packages/core/src/index.ts', import.meta.url)) },
		},
	},
});
