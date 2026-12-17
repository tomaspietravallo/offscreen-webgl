import type { OffscreenWebGLError, Runtime, ShaderUniformProps, Textures, UniformStream } from '@offscreen-webgl/core';

export interface OffscreenWebGLProps<V, F, VURL, FURL> {
	vertexShader?: V;
	vertexShaderURL?: VURL;
	fragmentShader?: F;
	fragmentShaderURL?: FURL;
	/** Render with WebGL2 (`unsupported` error where unavailable). Default `true`; `false` uses WebGL1. */
	webgl2?: boolean;
	refreshRate?: number;
	disableResizeObserver?: boolean;
	pauseWhenHidden?: boolean;
	/** Development only: show an overlay with frame rate, paint time, mode, size and status. */
	stats?: boolean;
	/** `u_*` uniforms, typed from the shader sources when they are literals. */
	uniforms?: ShaderUniformProps<NoInfer<V>, NoInfer<F>, NoInfer<VURL>, NoInfer<FURL>>;
	textures?: Textures;
	uniformStream?: UniformStream;
	/** Render with a specific runtime, e.g. `createRuntime({ mode: 'main-thread' })`. Read on mount. */
	runtime?: Runtime;
	onReady?: () => void;
	/** Errors are only logged in development when no handler is passed. */
	onError?: (error: OffscreenWebGLError) => void;
}
