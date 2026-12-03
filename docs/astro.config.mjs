import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import mdx from '@astrojs/mdx';
import { writeAgentDocs } from './scripts/agent-docs.mjs';

const site = 'https://tomaspietravallo.github.io';
const base = '/offscreen-webgl';

export default defineConfig({
	site,
	base,
	integrations: [
		react(),
		mdx(),
		{
			name: 'offscreen-webgl-agent-docs',
			hooks: {
				'astro:build:done': ({ dir }) => writeAgentDocs(dir, new URL(`${base}/`, site)),
			},
		},
	],
	vite: {
		resolve: {
			dedupe: ['react', 'react-dom'],
			alias: { '@offscreen-webgl/core': fileURLToPath(new URL('../packages/core/src/index.ts', import.meta.url)) },
		},
	},
});
