import { readFile, access } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import {
	contextAttributes,
	glslImport,
	imageTexture,
	cameraTexture,
	animation,
	errors,
	groupedMultipass,
	install,
	multipass,
	quickStart,
	streaming,
	uniforms,
} from '../src/examples/code-examples.ts';

const html = await readFile('dist/index.html', 'utf8');
assert.match(html, /<html[\s>]/i, 'Homepage must contain HTML');
assert.match(html, /offscreen-webgl/i, 'Homepage must identify the project');
assert.match(html, /Browser compatibility guidance/, 'Homepage must include compatibility guidance');
assert.match(html, /not a guarantee/, 'Compatibility guidance must remain advisory');
assert.match(html, /Suggested minimum browser versions/, 'Homepage must include the browser guidance table');
const assets = [...html.matchAll(/(?:href|src)="\/offscreen-webgl\/(_astro\/[^"?#]+\.(?:js|css))/g)];
assert.ok(assets.length, 'Homepage must reference a built CSS or JavaScript asset');
for (const [, asset] of assets) await access(resolve('dist', asset));
const [markdown, llmsIndex] = await Promise.all([readFile('dist/index.md', 'utf8'), readFile('dist/llms.txt', 'utf8')]);
assert.match(html, /rel="alternate" type="text\/markdown" href="\/offscreen-webgl\/index\.md"/);
assert.ok(markdown.startsWith('\uFEFF'), 'Markdown must declare UTF-8 even when served without a charset');
assert.equal(markdown.slice(1), llmsIndex, 'Both agent entry points must list the same guides');
assert.doesNotMatch(llmsIndex, /```/, 'The directory must omit code examples');
assert.match(html, /rel="describedby" href="\/offscreen-webgl\/llms\.txt"/);
const exampleGroups = { quickStart, uniforms, streaming, animation, multipass, groupedMultipass, errors };
assert.equal([...html.matchAll(/class="live-example"/g)].length, Object.keys(exampleGroups).length);
assert.equal([...html.matchAll(/data-inline-editor=/g)].length, Object.values(exampleGroups).flatMap(({ examples }) => examples).length);
for (const { label } of quickStart.examples) {
	const path = `${label.toLowerCase()}.md`;
	const guide = await readFile(`dist/${path}`, 'utf8');
	const installation = install.find(({ heading }) => heading === label);
	assert.ok(installation);
	assert.ok(llmsIndex.includes(`[${label}](https://tomaspietravallo.github.io/offscreen-webgl/${path})`));
	assert.ok(guide.startsWith(`\uFEFF# offscreen-webgl for ${label}\n`));
	assert.match(guide, /^## Quick start$/m);
	assert.match(guide, /StrictMode’s development/);
	assert.ok(guide.includes('number \\| boolean \\| array'), 'Markdown must escape pipes inside table cells');
	assert.match(guide, /Browser compatibility guidance/);
	for (const feature of ['queueMicrotask', 'Object.fromEntries']) {
		assert.ok(html.includes(`>${feature}</a>`), `Browser feature list must include ${feature}`);
		assert.ok(guide.includes(`[${feature}](`), `Markdown feature list must include ${feature}`);
	}
	assert.doesNotMatch(guide, /Copy agent prompt|<astro-island|Reset example GLSL|update the preview/);
	for (const { heading, examples } of install) {
		for (const { command } of examples) {
			assert.equal(guide.includes(command), heading === label, `${label} guide has incorrect install commands`);
		}
	}
	for (const [group, { examples }] of Object.entries({ ...exampleGroups, contextAttributes, glslImport, imageTexture, cameraTexture })) {
		for (const example of examples) {
			const block = ['```' + example.lang, example.code, '```'].join('\n');
			assert.equal(guide.includes(block), example.label === label, `${label} guide has incorrect ${group} examples`);
		}
	}
}
const gallery = await readFile('dist/gallery/index.html', 'utf8');
assert.match(gallery, /class="shader-thumbnail-placeholder"/, 'Gallery must include placeholders for visible hydration');
assert.doesNotMatch(gallery, /<offscreen-webgl[\s>]/i, 'Gallery shaders must mount only after hydration');
console.log(`Documentation smoke test passed (${assets.length} assets).`);
