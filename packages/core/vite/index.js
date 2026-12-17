/** @returns {import('vite').Plugin} */
export function glsl() {
	return {
		name: 'offscreen-webgl:glsl',
		enforce: 'pre',
		transform(source, id) {
			// Leave ?raw and ?url to Vite. Propagate edits to the importing
			// component's HMR boundary so it renders with the new string.
			if (!id.endsWith('.glsl')) return;
			return { code: `export default ${JSON.stringify(source)};`, map: null };
		},
	};
}
