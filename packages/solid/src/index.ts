/**
 * Solid shim over `<offscreen-webgl>`. All behaviour lives in the custom element; this component only
 * registers it, forwards props as element properties, and maps events onto `onReady` / `onError`.
 */
import { createEffect, createSignal, onCleanup, untrack } from 'solid-js';
import { dynamic, isServer } from '@solidjs/web';
import {
	DEFAULT_TAG_NAME,
	defineOffscreenWebGL,
	getDefaultRuntime,
	Result,
	type OffscreenWebGLElement,
	type OffscreenWebGLError,
	type Runtime,
	type ShaderUniformProps,
	type UniformRecord,
	type UniformValue,
	type Textures,
	type UniformStream,
	type WebGLUniformName,
} from '@offscreen-webgl/core';
// Re-exported from @offscreen-webgl/core so Solid users only need one import path.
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

const FILL = { display: 'block', width: '100%', height: '100%' };

/** Copies arrays so reactive proxies are never sent to the worker and later mutation is detected. */
function copyPasses(value: string | string[][] | undefined) {
	return Array.isArray(value) ? value.map((pass) => [...pass]) : value;
}

function copyUniforms(uniforms: object | undefined): UniformRecord | undefined {
	if (!uniforms) return undefined;
	const copy: UniformRecord = {};
	for (const [name, value] of Object.entries(uniforms) as [WebGLUniformName, UniformValue][])
		copy[name] = Array.isArray(value) ? [...value] : value;
	return copy;
}

export function OffscreenWebGL<
	const V extends string = '',
	const F extends string | string[][] = '',
	const VURL extends string | undefined = undefined,
	const FURL extends string | string[][] | undefined = undefined,
>(props: OffscreenWebGLProps<V, F, VURL, FURL>) {
	const [host, setHost] = createSignal<HTMLDivElement>();
	let element: OffscreenWebGLElement | undefined;
	let listeners: AbortController | undefined;

	// Start the worker during setup rather than after mount.
	if (!isServer) untrack(() => (props.runtime ?? getDefaultRuntime()).prewarm());

	onCleanup(() => listeners?.abort());
	createEffect(
		() => ({
			host: host(),
			runtime: props.runtime,
			config: {
				vertexShader: props.vertexShader,
				vertexShaderURL: props.vertexShaderURL,
				fragmentShader: copyPasses(props.fragmentShader),
				fragmentShaderURL: copyPasses(props.fragmentShaderURL),
				webgl2: props.webgl2,
				refreshRate: props.refreshRate,
				disableResizeObserver: props.disableResizeObserver,
				pauseWhenHidden: props.pauseWhenHidden,
				stats: props.stats,
				uniforms: copyUniforms(props.uniforms),
				textures: props.textures,
				uniformStream: props.uniformStream,
			},
		}),
		({ host, runtime, config }) => {
			if (!host) return;
			if (!element) {
				const defined = defineOffscreenWebGL();
				if (Result.isErr(defined)) {
					props.onError?.(defined.error);
					return;
				}
				element = document.createElement(DEFAULT_TAG_NAME) as OffscreenWebGLElement;
				const { signal } = (listeners = new AbortController());
				element.addEventListener('ready', () => props.onReady?.(), { signal });
				element.addEventListener(
					'error',
					(event) => {
						const handler = props.onError;
						if (!handler) return;
						event.preventDefault();
						handler(event.detail);
					},
					{ signal }
				);
			}
			// The element diffs values, so unchanged props never reach the renderer.
			element.runtime = runtime ?? null;
			element.configure(config);
			if (element.parentNode !== host) host.append(element);
		}
	);

	// Built without the Solid JSX transform, so the host is created through `dynamic`.
	const Host = dynamic(() => 'div');
	return Host({ ref: setHost, style: FILL });
}
