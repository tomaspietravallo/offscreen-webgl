import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';

// Type checks an adapter as a consumer sees it, against the packed package.
const run = (bin, ...args) => {
	const { status, stdout, stderr } = spawnSync(process.execPath, [`node_modules/${bin}`, ...args], { encoding: 'utf8' });
	return { status, output: stripVTControlCharacters(stdout + stderr) };
};

const clean = (name, { status, output }) => assert.equal(status, 0, `${name} types:\n${output}`);

/** Every line after an `expect-error` comment must fail, and no other line may. */
const marked = (name, file, { output }, pattern) => {
	const lines = readFileSync(file, 'utf8').split('\n');
	const expected = lines.flatMap((line, index) => (line.includes('<!-- expect-error') ? [index + 2] : []));
	const actual = [...new Set([...output.matchAll(pattern)].map((match) => Number(match[1])))].sort((a, b) => a - b);
	assert.deepEqual(actual, expected, `${name} types: errors on unexpected lines\n${output}`);
};

const checks = {
	vue: () => clean('vue', run('vue-tsc/bin/vue-tsc.js', '-p', 'tsconfig.vue.json')),
	svelte: () =>
		marked(
			'svelte',
			'types/svelte.svelte',
			run('svelte-check/bin/svelte-check', '--tsconfig', 'tsconfig.svelte.json', '--output', 'machine'),
			/ERROR "types\/svelte\.svelte" (\d+):/g
		),
	solid: () => clean('solid', run('typescript/bin/tsc', '-p', 'tsconfig.solid.json')),
	angular: () =>
		marked(
			'angular',
			'types/angular.ts',
			run('@angular/compiler-cli/bundles/src/bin/ngc.js', '-p', 'tsconfig.angular-types.json'),
			/types\/angular\.ts:(\d+):\d+ - error/g
		),
};

checks[process.argv[2]]();
