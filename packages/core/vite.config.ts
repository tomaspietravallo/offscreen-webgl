import { defineConfig } from 'vite';
import dts from 'vite-plugin-dts';

export default defineConfig({
	build: {
		lib: {
			entry: './src/index.ts',
			fileName: (format) => (format === 'cjs' ? 'index.cjs' : 'index.es.js'),
			formats: ['cjs', 'es'],
		},
		sourcemap: true,
		emptyOutDir: true,
	},
	plugins: [dts({ entryRoot: 'src' })],
});
