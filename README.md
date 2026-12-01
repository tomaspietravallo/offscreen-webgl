# offscreen-webgl

[![@offscreen-webgl/core](https://img.shields.io/npm/v/@offscreen-webgl/core?color=blue&label=%40offscreen-webgl%2Fcore)](https://www.npmjs.com/package/@offscreen-webgl/core)
[![@offscreen-webgl/react](https://img.shields.io/npm/v/@offscreen-webgl/react?color=blue&label=%40offscreen-webgl%2Freact)](https://www.npmjs.com/package/@offscreen-webgl/react)
[![MIT license](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

Framework-agnostic WebGL fragment shader rendering with an OffscreenCanvas and a shared Web Worker. Use the `<offscreen-webgl>` custom element anywhere, or the optional React wrapper.

**[Read the documentation →](https://tomaspietravallo.github.io/offscreen-webgl/)** for the API, live examples, browser requirements, and usage guides.

> [!WARNING]
> This project is alpha software. The API may change before a stable release.

## Features

- Render off the main thread, with multiple canvases sharing a WebGL context. Falls back to the main thread when Web Workers or OffscreenCanvas are unavailable.
- Framework agnostic: a standard custom element, plus an optional thin React wrapper.
- Pass uniforms as props, properties or attributes, or use a uniform stream for frequent updates.
- Compose multiple shader passes with framebuffer effects.
- Zero dependencies.

## Packages

| Package                                                                          | Use it for                                                           |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| [`@offscreen-webgl/core`](https://www.npmjs.com/package/@offscreen-webgl/core)   | The `<offscreen-webgl>` custom element and runtime. No dependencies. |
| [`@offscreen-webgl/react`](https://www.npmjs.com/package/@offscreen-webgl/react) | The `OffscreenWebGL` React component. Requires React 17 or later.    |

```sh
npm install @offscreen-webgl/core   # custom element, any framework or none
npm install @offscreen-webgl/react  # React (installs the core too)
```

Both packages are released together with the same version. `@offscreen-webgl/react` was previously published as `react-offscreen-webgl`.

## React

Give the component a sized parent and a GLSL fragment shader. The canvas fills its parent.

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

`u_*` props become uniforms, `f_*` props are serialised and run next to the renderer (names containing `each` run every frame), and `onReady` / `onError` map to the element's events. The component renders on the server and starts on the client after hydration.

## Custom element

```html
<div style="width: 400px; height: 400px">
	<offscreen-webgl fragment-shader-url="/shader.glsl" u_speed="2" u_color="1, 0, 0"></offscreen-webgl>
</div>

<script type="module">
	import { defineOffscreenWebGL } from '@offscreen-webgl/core';

	defineOffscreenWebGL(); // registers <offscreen-webgl>; pass a name to use another tag

	const element = document.querySelector('offscreen-webgl');
	element.uniforms = { u_speed: 3 }; // properties take precedence over u_* attributes
	element.addEventListener('ready', () => console.log('rendering'));
	element.addEventListener('error', (event) => {
		event.preventDefault(); // handled: skips the development console log
		console.warn(event.detail.kind, event.detail.message);
	});
</script>
```

| Property                | Attribute                 | Notes                                                                         |
| ----------------------- | ------------------------- | ----------------------------------------------------------------------------- |
| `vertexShader`          | `vertex-shader`           |                                                                               |
| `vertexShaderURL`       | `vertex-shader-url`       |                                                                               |
| `fragmentShader`        | `fragment-shader`         | Property also accepts `string[][]` for multipass groups.                      |
| `fragmentShaderURL`     | `fragment-shader-url`     | Property also accepts `string[][]`.                                           |
| `refreshRate`           | `refresh-rate`            | Frames per second for `f_each*` callbacks. Default 30.                        |
| `pauseWhenHidden`       | `pause-when-hidden`       | Default `true`. Set the attribute to `"false"` to keep rendering.             |
| `disableResizeObserver` | `disable-resize-observer` |                                                                               |
| `uniforms`              | `u_*`                     | Attribute values are `"1.5"` or `"1, 0, 0"`. HTML lowercases attribute names. |
| `functions`             |                           | `f_*` callbacks.                                                              |
| `uniformStream`         |                           | See `createUniformStream`.                                                    |
| `runtime`               |                           | See below.                                                                    |
| `stats`                 | `stats`                   | Development only: overlay with frame rate, paint time, mode, size and status. |

The element puts its `<canvas>` in the light DOM (reusing a child `<canvas>` if there is one) and reflects `data-loading`, `data-ready` and `data-error` on both.

## Runtimes: worker or main thread

By default, every element shares one runtime that renders in a Web Worker and falls back to the main thread when that is not supported. To choose explicitly:

```ts
import { createRuntime } from '@offscreen-webgl/core'; // also re-exported by @offscreen-webgl/react

const runtime = createRuntime({ mode: 'main-thread' }); // 'auto' | 'worker' | 'main-thread'
element.runtime = runtime; // or <OffscreenWebGL runtime={runtime} />
```

The worker is a separate file, `@offscreen-webgl/core/worker.js`, loaded with the standard `new Worker(new URL('./worker.js', import.meta.url))` pattern:

- Vite, webpack 5 and Parcel bundle it automatically. With Vite, also exclude the core from dependency pre-bundling, or the dev server cannot find the worker: `optimizeDeps: { exclude: ['@offscreen-webgl/core'] }`.
- With esbuild or other tools that do not follow the pattern, serve `@offscreen-webgl/core/worker.js` (and `worker-capture.js`, if you use capture) next to your bundle, or pass its URL: `createRuntime({ createWorker: () => new Worker(url, { type: 'module' }) })`.
- If the worker script cannot load, `auto` mode renders on the main thread instead, before it takes over any canvas.

The worker needs no `blob:` source, so a Content Security Policy with `worker-src 'self'` is enough. `f_*` callbacks are still compiled with `new Function`, which a policy without `'unsafe-eval'` blocks.

## Capture

```ts
import { record, snapshot } from '@offscreen-webgl/core/capture';

const image = await snapshot(element, { type: 'image/png' }); // also 'image/webp' and 'image/jpeg', with `quality`
if (image._tag === 'Ok') download(image.value);

const loop = await record(element, { duration: 4000, fps: 60 }); // a 4 second WebM loop
```

Both take an element or a session and return a `Result` holding a `Blob`. In React, a `ref` on the component gives the element: `<OffscreenWebGL ref={ref} />`, then `record(ref.current, ...)`. With pnpm or another package manager that does not hoist, add `@offscreen-webgl/core` to your dependencies to import it.

Capture is a separate entry, so apps that never import it do not bundle it. The encoder and muxers load on first use, wherever the renderer runs: in worker mode the worker fetches `worker-capture.js` (next to `worker.js`; serve both if your bundler does not), encodes there, and only the finished file crosses to the main thread.

| `record` option | Default     | Purpose                                                                                      |
| --------------- | ----------- | -------------------------------------------------------------------------------------------- |
| `duration`      | required    | Length in milliseconds.                                                                      |
| `fps`           | `60`        | Frames per second of the file.                                                               |
| `format`        | `'webm'`    | `'webm'` (VP9, or VP8) or `'mp4'` (H.264).                                                   |
| `mode`          | `'offline'` | `'offline'` renders each frame at an exact time; `'realtime'` encodes frames as they appear. |
| `codec`         | per format  | A WebCodecs codec string. The default picks a level that fits the canvas size.               |
| `bitrate`       | encoder     | Bits per second.                                                                             |
| `signal`        |             | An `AbortSignal`; aborting resolves to an `aborted` error.                                   |
| `onProgress`    |             | Called with `{ frame, total }`.                                                              |

Offline recording runs the `f_each*` callbacks at `timeElapsed` = 0, `1000 / fps`, `2000 / fps`… (awaiting them) and paints each frame, so a loop comes out exact however fast the machine is, as long as the callbacks only depend on `frame` and `timeElapsed`. The visible canvas keeps its current frame meanwhile, uniform stream values are held, and other updates to that element wait until the recording ends. Real-time recording captures what is painted, so callbacks must call `paintCanvas()`. Frame dimensions are rounded down to even numbers. A browser without WebCodecs, or without an encoder for the codec, gives an `unsupported` error; capturing before the element is ready gives `invalid-state`; disconnecting the element aborts its recordings.

## Errors

Every failure is an `OffscreenWebGLError` with a `kind`: `compile`, `link`, `fetch`, `context-lost`, `callback`, `worker`, `unsupported`, `invalid-input`, `invalid-state`, `cleanup`, `encode` or `aborted`. Renderer methods available to `f_*` callbacks return a tagged `Result` (`{ _tag: 'Ok', value }` or `{ _tag: 'Err', error }`) instead of throwing. The `Result` helpers are exported.

## Project links

[Documentation](https://tomaspietravallo.github.io/offscreen-webgl/) · [Releases](https://github.com/tomaspietravallo/offscreen-webgl/releases) · [Contributing](./CONTRIBUTING.md) · [MIT License](./LICENSE)
