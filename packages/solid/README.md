# @offscreen-webgl/solid

Native Solid 2 component for rendering shaders with `@offscreen-webgl/core`. Use it in a Solid 2 app with `@solidjs/web` and, for Vite, `@solidjs/vite-plugin`. This adapter is currently available in the workspace.

```tsx
import { OffscreenWebGL } from '@offscreen-webgl/solid';

const shader = `precision highp float;
uniform vec2 u_resolution;

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  gl_FragColor = vec4(uv.x, uv.y, 1.0, 1.0);
}`;

export function Scene() {
	return (
		<div style={{ height: '20rem' }}>
			<OffscreenWebGL fragmentShader={shader} />
		</div>
	);
}
```

The component fills its parent. Give the parent a height. Pass GLSL through `vertexShader` or `fragmentShader`, or load it with `vertexShaderURL` or `fragmentShaderURL`. Both fragment inputs accept nested arrays for multipass rendering. Use the `uniforms` prop for a map such as `{ u_gain: 0.5 }` and `uniformStream` for high-frequency values created with `createUniformStream`.

`ready` fires when rendering starts or the WebGL context is restored. The error handler receives an `OffscreenWebGLError`. Server rendering produces a placeholder and the browser starts rendering when the component mounts.

For Vite development, add `@offscreen-webgl/core` to `optimizeDeps.exclude` so Vite resolves the bundled worker next to the core entry.
