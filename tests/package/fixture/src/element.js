import { createUniformStream, defineOffscreenWebGL } from '@offscreen-webgl/core';

const solid = 'precision mediump float; uniform vec3 u_color; void main() { gl_FragColor = vec4(u_color, 1.0); }';

/** Markup for three elements: attribute uniforms, a uniform stream, and the default shader. */
export const markup = [
	`<offscreen-webgl fragment-shader="${solid}" u_color="1, 0, 0"><canvas></canvas></offscreen-webgl>`,
	`<offscreen-webgl id="stream" fragment-shader="${solid}"><canvas></canvas></offscreen-webgl>`,
	`<offscreen-webgl><canvas></canvas></offscreen-webgl>`,
]
	.map((element) => `<div style="width: 40px; height: 20px">${element}</div>`)
	.join('');

export function start() {
	const result = defineOffscreenWebGL();
	if (result._tag === 'Err') throw result.error;
	document.getElementById('stream').uniformStream = createUniformStream({ u_color: [0, 0, 1] });
}
