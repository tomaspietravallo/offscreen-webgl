import { Component, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { createUniformStream, OffscreenWebGL } from '@offscreen-webgl/angular';
import { blue, error, initialColor, ready, red, uniforms } from './shaders';

@Component({
	selector: 'adapter-fixture',
	imports: [OffscreenWebGL],
	host: {
		'(document:copy)': 'stream.set("u_color", [1, 1, 0])',
		'(document:cut)': 'shader.set([[blue]])',
		'(document:paste)': 'url.set([["/green.glsl"]])',
		'(document:keydown)': 'url.set(undefined); shader.set("invalid shader")',
		'(document:keyup)': 'visible.set(false)',
	},
	template: `
		@if (visible()) {
			<offscreen-webgl-view
				[fragmentShader]="shader()"
				[fragmentShaderURL]="url()"
				[uniforms]="uniforms"
				[uniformStream]="stream"
				(ready)="ready()"
				(error)="error($event)"
			/>
		}
	`,
})
class App {
	readonly visible = signal(true);
	readonly shader = signal<string | string[][]>(red);
	readonly url = signal<string[][] | undefined>(undefined);
	readonly stream = createUniformStream(initialColor);
	readonly blue = blue;
	readonly uniforms = uniforms;
	readonly ready = ready;
	readonly error = error;
}

void bootstrapApplication(App);
