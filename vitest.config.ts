import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const headed = process.env.HEADED === 'true';
const isolated = process.env.CROSS_ORIGIN_ISOLATED === 'true';
const updateSnapshots = process.env.UPDATE_SNAPSHOTS === '1' || process.env.UPDATE_SNAPSHOTS === 'true';

// Visual tests force SwiftShader, sRGB and a device pixel ratio of 1 so pixels match across machines.
const deterministic = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-color-profile=srgb'];

const browser = (extraArgs: string[] = [], context = {}) => ({
	enabled: true,
	provider: 'playwright' as const,
	headless: !headed,
	instances: [
		{
			browser: 'chromium' as const,
			launch: {
				channel: 'chromium',
				args: ['--no-sandbox', '--disable-setuid-sandbox', '--enable-webgl', '--use-gl=angle', ...extraArgs],
			},
			context,
		},
	],
});

export default defineConfig({
	server: {
		headers: isolated ? { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } : {},
	},
	optimizeDeps: { include: ['react/jsx-dev-runtime'] },
	// The React shim imports the core by package name; resolve it to the source in development.
	resolve: { alias: { '@offscreen-webgl/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)) } },
	test: {
		projects: [
			{
				test: {
					name: 'unit',
					include: ['tests/unit/**/*.test.ts'],
					environment: 'node',
				},
			},
			{
				extends: true,
				test: {
					name: 'browser',
					include: ['tests/browser/**/*.test.ts'],
					provide: { isolated },
					browser: browser(),
				},
			},
			{
				extends: true,
				test: {
					name: 'visual',
					include: ['tests/visual/**/*.test.ts'],
					provide: { updateSnapshots },
					browser: browser(deterministic, { deviceScaleFactor: 1 }),
				},
			},
		],
	},
});
