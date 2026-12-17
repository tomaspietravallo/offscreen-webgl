import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { shaderModule, workerURL } from './shared.js';

const entry = fileURLToPath(new URL('../dist/index.es.js', import.meta.url));
const worker = fileURLToPath(new URL('../dist/worker.js', import.meta.url));

/** @returns {import('rollup').Plugin} */
export function offscreenWebGL() {
	return {
		name: 'offscreen-webgl',
		async transform(source, id) {
			if (id !== entry) return shaderModule(source, id);
			if (!workerURL.test(source)) this.error('Could not locate the Offscreen WebGL worker URL');
			this.addWatchFile(worker);
			const ref = this.emitFile({ type: 'asset', name: 'worker.js', source: await readFile(worker) });
			return { code: source.replace(workerURL, `import.meta.ROLLUP_FILE_URL_${ref}`), map: null };
		},
	};
}
