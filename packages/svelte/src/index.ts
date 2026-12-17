export { default as OffscreenWebGL } from './OffscreenWebGL.svelte';
export type { OffscreenWebGLProps } from './props.js';
// Re-exported from @offscreen-webgl/core so Svelte users only need one import path.
export {
	createRuntime,
	createUniformStream,
	OffscreenWebGLError,
	type OffscreenWebGLErrorKind,
	type Runtime,
	type RuntimeMode,
	type UniformsOfSource,
	type Textures,
	type UniformStream,
} from '@offscreen-webgl/core';
