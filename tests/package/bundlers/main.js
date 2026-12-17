import { defineOffscreenWebGL } from '@offscreen-webgl/core';
import shader from './solid.glsl';

defineOffscreenWebGL();
for (const color of [[1, 0, 0], [0, 0, 1], null]) {
	const box = document.createElement('div');
	box.style.cssText = 'width: 40px; height: 20px';
	const element = document.createElement('offscreen-webgl');
	if (color) element.configure({ fragmentShader: shader, uniforms: { u_color: color } });
	box.append(element);
	document.body.append(box);
}
