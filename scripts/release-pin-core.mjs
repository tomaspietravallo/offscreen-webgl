/**
 * Local semantic-release plugin: pins @offscreen-webgl/react's dependency on @offscreen-webgl/core to
 * the version being released. `@semantic-release/npm` bumps each package's own version during
 * `prepare`; this runs right after it, before the packages are published and committed.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const CORE = '@offscreen-webgl/core';
const REACT_MANIFEST = 'packages/react/package.json';

export async function prepare(_pluginConfig, { cwd, nextRelease, logger }) {
	const path = join(cwd, REACT_MANIFEST);
	const manifest = JSON.parse(await readFile(path, 'utf8'));
	if (!manifest.dependencies?.[CORE]) throw new Error(`release-pin-core: ${REACT_MANIFEST} does not depend on ${CORE}`);
	manifest.dependencies[CORE] = nextRelease.version;
	await writeFile(path, `${JSON.stringify(manifest, null, '\t')}\n`);
	logger.log(`Pinned ${CORE} to ${nextRelease.version} in ${REACT_MANIFEST}`);
}
