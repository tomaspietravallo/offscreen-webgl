// @offscreen-webgl/core: the framework-agnostic <offscreen-webgl> custom element and rendering runtime.
export { defineOffscreenWebGL, DEFAULT_TAG_NAME } from './element/define';
export type { OffscreenWebGLElement, OffscreenWebGLElementConstructor, OffscreenWebGLEventMap } from './element/element';
export type { OffscreenWebGLConfig } from './element/config';
export type { ViewState } from './element/controller';
export { createRuntime, getDefaultRuntime } from './runtime';
export { supportsWorkerRendering } from './backends/worker';
export type { ConnectOptions, Runtime, RuntimeMode, RuntimeOptions, Session, SessionEvent } from './runtime';
export type { WebGLManager, RunOnWorkerContextFn, RunOnWorkerContextFnName } from './renderer/renderer';
export type { UniformComponent, UniformRecord, UniformValue, WebGLUniformName } from './uniforms';
export type { ShaderUniformProps, UniformsOfSource } from './uniform-types';
export { createUniformStream, type UniformStream } from './uniform-stream';
export { OffscreenWebGLError, type OffscreenWebGLErrorKind } from './errors';
export { DEFAULT_FS_SHADER, DEFAULT_FS_SHADER_ES300, DEFAULT_VS_SHADER, DEFAULT_VS_SHADER_ES300 } from './defaults';
export { Result, pipe } from './fx';
