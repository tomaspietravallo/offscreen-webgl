import { defineConfig } from 'vite';
import dts from 'vite-plugin-dts';

// React and the core stay external, in both the JS and the type declarations: the React package must
// never ship its own copy of the core (that would mean a second worker and WebGL context).
const external = (id: string) => /^react(-dom)?(\/|$)/.test(id) || id === '@offscreen-webgl/core';

export default defineConfig({
	build: {
		lib: {
			entry: './src/index.ts',
			fileName: (format) => (format === 'cjs' ? 'index.cjs' : 'index.es.js'),
			formats: ['cjs', 'es'],
		},
		rollupOptions: { external },
		sourcemap: true,
		emptyOutDir: true,
	},
	plugins: [dts({ entryRoot: 'src', aliasesExclude: ['@offscreen-webgl/core'] })],
});
