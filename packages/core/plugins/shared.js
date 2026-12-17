// Propagate edits to the importing component's HMR boundary. Leave ?raw and ?url to Vite.
export function shaderModule(source, id) {
	if (id.endsWith('.glsl')) return { code: `export default ${JSON.stringify(source)};`, map: null };
}

// Matches the portable ESM entry emitted by portableWorkerURL in vite.config.ts.
export const workerURL = /new URL\(\s*["']\.\/worker\.js["'],\s*import\.meta\.url\s*\)/;
