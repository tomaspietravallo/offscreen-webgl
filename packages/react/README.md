# @offscreen-webgl/react

React component for [`@offscreen-webgl/core`](https://www.npmjs.com/package/@offscreen-webgl/core): render WebGL fragment shaders with an OffscreenCanvas and a shared Web Worker. Works with React 17 and later, including server rendering.

```sh
npm install @offscreen-webgl/react
```

```tsx
import { OffscreenWebGL } from '@offscreen-webgl/react';

export default function App() {
	return (
		<div style={{ width: 400, height: 400 }}>
			<OffscreenWebGL fragmentShader={shader} u_color={[1, 0, 0]} />
		</div>
	);
}
```

Previously published as `react-offscreen-webgl`.

**[Documentation](https://tomaspietravallo.github.io/offscreen-webgl/)** · [Repository](https://github.com/tomaspietravallo/offscreen-webgl) · MIT License
