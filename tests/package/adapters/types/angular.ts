import { Component } from '@angular/core';
import { OffscreenWebGL, type OffscreenWebGLError } from '@offscreen-webgl/angular';
import { dynamic, fragment, vertex } from './shaders';

// Each line after an expect-error comment must fail to type check; every other line must pass.
@Component({
	selector: 'adapter-types',
	imports: [OffscreenWebGL],
	template: `
		<offscreen-webgl-view
			[fragmentShader]="fragment"
			[uniforms]="{ u_color: [1, 0, 0], u_gain: 1 }"
			(error)="onError($event)"
			(ready)="(0)"
		/>
		<offscreen-webgl-view [vertexShader]="vertex" [fragmentShader]="fragment" [uniforms]="{ u_offset: [1, 2], u_gain: 1 }" />
		<offscreen-webgl-view [fragmentShader]="groups" [uniforms]="{ u_a: 1, u_b: [1, 2] }" />
		<offscreen-webgl-view fragmentShaderURL="shader.glsl" [uniforms]="{ u_any: [1, 2] }" />
		<offscreen-webgl-view [fragmentShader]="dynamic" [uniforms]="{ u_any: 1 }" />
		<!-- expect-error wrong vector length -->
		<offscreen-webgl-view [fragmentShader]="fragment" [uniforms]="{ u_color: [1, 0] }" />
		<!-- expect-error misspelled uniform -->
		<offscreen-webgl-view [fragmentShader]="fragment" [uniforms]="{ u_colour: [1, 0, 0] }" />
		<!-- expect-error managed uniform -->
		<offscreen-webgl-view [fragmentShader]="fragment" [uniforms]="{ u_time: 1 }" />
	`,
})
export class AdapterTypes {
	readonly fragment = fragment;
	readonly vertex = vertex;
	readonly dynamic = dynamic;
	readonly groups: [['uniform float u_a;', 'uniform vec2 u_b;']] = [['uniform float u_a;', 'uniform vec2 u_b;']];
	onError(error: OffscreenWebGLError) {
		return error.kind;
	}
}
