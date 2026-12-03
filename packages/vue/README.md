# @offscreen-webgl/vue

Native Vue 3 component for rendering shaders with `@offscreen-webgl/core`. This adapter is currently available in the workspace.

```vue
<script setup>
import { OffscreenWebGL } from '@offscreen-webgl/vue';

const shader = `precision highp float;
uniform vec2 u_resolution;

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  gl_FragColor = vec4(uv.x, uv.y, 1.0, 1.0);
}`;
</script>

<template>
	<div style="height: 20rem">
		<OffscreenWebGL :fragmentShader="shader" />
	</div>
</template>
```

The component fills its parent. Give the parent a height. Pass GLSL through `vertexShader` or `fragmentShader`, or load it with `vertexShaderURL` or `fragmentShaderURL`. Both fragment inputs accept nested arrays for multipass rendering. Use the `uniforms` prop for a map such as `{ u_gain: 0.5 }` and `uniformStream` for high-frequency values created with `createUniformStream`.

`ready` fires when rendering starts or the WebGL context is restored. The error handler receives an `OffscreenWebGLError`. Server rendering produces a placeholder and the browser starts rendering when the component mounts.

For Vite development, add `@offscreen-webgl/core` to `optimizeDeps.exclude` so Vite resolves the bundled worker next to the core entry.
