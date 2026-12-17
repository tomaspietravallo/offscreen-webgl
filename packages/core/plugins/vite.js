import { shaderModule } from './shared.js';

/** @returns {import('vite').Plugin} */
export function offscreenWebGL() {
	return {
		name: 'offscreen-webgl',
		enforce: 'pre',
		config() {
			// Pre-bundling moves the entry away from its sibling worker.js.
			return { optimizeDeps: { exclude: ['@offscreen-webgl/core'] } };
		},
		transform: shaderModule,
	};
}
