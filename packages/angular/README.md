# @offscreen-webgl/angular

Standalone Angular 22 component for rendering shaders with `@offscreen-webgl/core`.

```ts
import { Component } from '@angular/core';
import { OffscreenWebGL } from '@offscreen-webgl/angular';

const shader = `precision highp float;
uniform vec2 u_resolution;

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  gl_FragColor = vec4(uv.x, uv.y, 1.0, 1.0);
}`;

@Component({
	selector: 'app-scene',
	imports: [OffscreenWebGL],
	template: `
		<div style="height: 20rem">
			<offscreen-webgl-view [fragmentShader]="fragmentShader" />
		</div>
	`,
})
export class Scene {
	readonly fragmentShader = shader;
}
```

The component fills its parent. Give the parent a height. Pass GLSL through `vertexShader` or `fragmentShader`, or load it with `vertexShaderURL` or `fragmentShaderURL`. Both fragment inputs accept nested arrays for multipass rendering. Use the `uniforms` prop for a map such as `{ u_gain: 0.5 }`, typed from the shader when its source is a literal, and `uniformStream` for high-frequency values created with `createUniformStream`.

`ready` fires when rendering starts or the WebGL context is restored. `error` receives an `OffscreenWebGLError`, and errors are not logged. Server rendering produces a placeholder and the browser starts rendering when the component mounts.

To use the worker with the Angular application builder, add this entry to the build target's `assets` array. The builder leaves the dependency's worker URL relative to the application bundle.

```json
{ "glob": "worker.js", "input": "node_modules/@offscreen-webgl/core/dist", "output": "/" }
```
