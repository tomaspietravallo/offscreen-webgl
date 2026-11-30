# @offscreen-webgl/core

Framework-agnostic WebGL fragment shader rendering with an OffscreenCanvas and a shared Web Worker, as the `<offscreen-webgl>` custom element. Zero dependencies.

```sh
npm install @offscreen-webgl/core
```

```html
<div style="width: 400px; height: 400px">
	<offscreen-webgl fragment-shader-url="/shader.glsl" u_color="1, 0, 0"></offscreen-webgl>
</div>

<script type="module">
	import { defineOffscreenWebGL } from '@offscreen-webgl/core';

	defineOffscreenWebGL();
</script>
```

Using React? Install [`@offscreen-webgl/react`](https://www.npmjs.com/package/@offscreen-webgl/react).

**[Documentation](https://tomaspietravallo.github.io/offscreen-webgl/)** · [Repository](https://github.com/tomaspietravallo/offscreen-webgl) · MIT License
