# offscreen-webgl

[![npm version](https://img.shields.io/npm/v/@offscreen-webgl/core?label=offscreen-webgl)](https://www.npmjs.com/package/@offscreen-webgl/core)
[![MIT license](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

Render GLSL fragment shaders in your web app. offscreen-webgl uses an OffscreenCanvas and a shared Web Worker to keep rendering off the main thread. In the default runtime, canvases using the same WebGL version share one context. Rendering falls back to the main thread when the worker is unavailable.

[Documentation](https://tomaspietravallo.github.io/offscreen-webgl/) · [Shader playground](https://tomaspietravallo.github.io/offscreen-webgl/playground/) · [Shader gallery](https://tomaspietravallo.github.io/offscreen-webgl/gallery/)

## Choose your package

| App                             | Install                                | Guide                             |
| ------------------------------- | -------------------------------------- | --------------------------------- |
| React 17+                       | `npm install @offscreen-webgl/react`   | [React](./packages/react)         |
| Vue 3.5+                        | `npm install @offscreen-webgl/vue`     | [Vue](./packages/vue)             |
| Angular 22                      | `npm install @offscreen-webgl/angular` | [Angular](./packages/angular)     |
| Svelte 5                        | `npm install @offscreen-webgl/svelte`  | [Svelte](./packages/svelte)       |
| Solid 2                         | `npm install @offscreen-webgl/solid`   | [Solid](./packages/solid)         |
| Plain HTML or another framework | `npm install @offscreen-webgl/core`    | [Custom element](./packages/core) |

The framework adapters include the core as a dependency. The core has zero runtime dependencies.

## Quick start

Give the component a sized parent and a fragment shader. The canvas fills the parent.

```tsx
import { OffscreenWebGL } from '@offscreen-webgl/react';

const shader = `
  precision highp float;
  uniform vec2 u_resolution;

  void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    gl_FragColor = vec4(uv.x, uv.y, 0.0, 1.0);
  }
`;

export default function App() {
	return (
		<div style={{ width: 400, height: 400 }}>
			<OffscreenWebGL fragmentShader={shader} />
		</div>
	);
}
```

For plain HTML, register the custom element once in your client entry point. This example assumes a bundler that resolves npm imports and a shader served at `/shader.glsl`.

```html
<div style="width: 400px; height: 400px">
	<offscreen-webgl fragment-shader-url="/shader.glsl"></offscreen-webgl>
</div>

<script type="module">
	import { defineOffscreenWebGL } from '@offscreen-webgl/core';

	defineOffscreenWebGL();
</script>
```

## What you can build

- **Animated shaders.** The renderer supplies `u_resolution`, `u_time`, and `u_frame`. Animations pause when their canvases are hidden by default.
- **Interactive effects.** Set custom uniforms from your app or use `createUniformStream` for high-frequency inputs such as pointer position.
- **Images and cameras.** Bind a URL, image, video or camera stream to a GLSL `sampler2D` with `textures={{ u_image: source }}`.
- **Multi-pass effects.** Chain fragment shaders through framebuffer textures with nested shader arrays.
- **WebGL 1 or 2.** WebGL 2 is the default and supports GLSL ES 3.00. Set `webgl2` to `false` for WebGL 1.

See the [API reference and framework examples](https://tomaspietravallo.github.io/offscreen-webgl/#quick-start) and the [browser compatibility guidance](https://tomaspietravallo.github.io/offscreen-webgl/#browser-compatibility).

[Markdown docs](https://tomaspietravallo.github.io/offscreen-webgl/index.md) · [Releases](https://github.com/tomaspietravallo/offscreen-webgl/releases) · [Contributing](./CONTRIBUTING.md) · [MIT License](./LICENSE)
