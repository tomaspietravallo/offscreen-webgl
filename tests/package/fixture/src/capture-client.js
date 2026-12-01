import { record, snapshot } from '@offscreen-webgl/core/capture';
import { markup, start } from './element.js';

// Server-rendered in the esbuild case; the Vite build page starts empty.
if (!document.querySelector('offscreen-webgl')) document.body.insertAdjacentHTML('afterbegin', markup);

// Snapshot and record the first element once it renders, and report the blob types.
const element = document.querySelector('offscreen-webgl');
element.addEventListener(
	'ready',
	async () => {
		const results = [await snapshot(element), await record(element, { duration: 200, fps: 10 })];
		document.body.dataset.capture = JSON.stringify(
			results.map((result) => (result._tag === 'Ok' ? result.value.type : result.error.message))
		);
	},
	{ once: true }
);
start();
