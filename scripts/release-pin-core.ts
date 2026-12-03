/**
 * Local semantic-release plugin: pins @offscreen-webgl/react's dependency on @offscreen-webgl/core to
 * the version being released. `@semantic-release/npm` bumps each package's own version during
 * `prepare`; this runs right after it, before the packages are published and committed.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const CORE = '@offscreen-webgl/core';
const REACT_MANIFEST = 'packages/react/package.json';

interface PrepareContext {
	cwd: string;
	nextRelease: { version: string };
	logger: { log(message: string): void };
}

export async function prepare(_pluginConfig: unknown, { cwd, nextRelease, logger }: PrepareContext) {
	const path = join(cwd, REACT_MANIFEST);
	const manifest: unknown = JSON.parse(await readFile(path, 'utf8'));
	if (
		typeof manifest !== 'object' ||
		manifest === null ||
		!('dependencies' in manifest) ||
		typeof manifest.dependencies !== 'object' ||
		manifest.dependencies === null ||
		!(CORE in manifest.dependencies) ||
		typeof manifest.dependencies[CORE] !== 'string'
	) {
		throw new Error(`release-pin-core: ${REACT_MANIFEST} does not depend on ${CORE}`);
	}
	manifest.dependencies[CORE] = nextRelease.version;
	await writeFile(path, `${JSON.stringify(manifest, null, '\t')}\n`);
	logger.log(`Pinned ${CORE} to ${nextRelease.version} in ${REACT_MANIFEST}`);
}
