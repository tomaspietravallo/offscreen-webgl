import { defineConfig } from 'vite';
import dts from 'vite-plugin-dts';

export default defineConfig({
	build: {
		lib: { entry: './src/index.ts', fileName: () => 'index.es.js', formats: ['es'] },
		rollupOptions: { external: ['@offscreen-webgl/core', 'vue'] },
		sourcemap: true,
	},
	plugins: [dts({ entryRoot: 'src', aliasesExclude: ['@offscreen-webgl/core'] })],
});
