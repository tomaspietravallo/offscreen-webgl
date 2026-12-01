import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig({
	plugins: [react()],
	// The core's source loads its capture module with import() inside the worker.
	worker: { format: 'es' },
	resolve: { alias: { '@offscreen-webgl/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)) } },
});
