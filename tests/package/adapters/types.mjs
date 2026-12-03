import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

// Type checks an adapter as a consumer sees it, against the packed package.
const run = (bin, ...args) => {
	const { status, stdout, stderr } = spawnSync(process.execPath, [`node_modules/${bin}`, ...args], { encoding: 'utf8' });
	return { status, output: stripVTControlCharacters(stdout + stderr) };
};

const clean = (name, { status, output }) => assert.equal(status, 0, `${name} types:\n${output}`);

const checks = {
	vue: () => clean('vue', run('vue-tsc/bin/vue-tsc.js', '-p', 'tsconfig.vue.json')),
};

checks[process.argv[2]]();
