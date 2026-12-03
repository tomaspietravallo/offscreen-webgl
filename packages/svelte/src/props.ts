import type { OffscreenWebGLConfig, OffscreenWebGLError, Runtime } from '@offscreen-webgl/core';

export type OffscreenWebGLProps = Partial<OffscreenWebGLConfig> & {
	runtime?: Runtime;
	onReady?: () => void;
	onError?: (error: OffscreenWebGLError) => void;
};
