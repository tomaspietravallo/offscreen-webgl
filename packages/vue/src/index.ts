/**
 * Vue shim over `<offscreen-webgl>`. All behaviour lives in the custom element; this component only
 * registers it, forwards props as element properties, and maps events onto `onReady` / `onError`.
 */
import { defineComponent, h, onBeforeUnmount, onMounted, ref, toRaw, watchEffect } from 'vue';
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
// Re-exported from @offscreen-webgl/core so Vue users only need one import path.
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
	/** Bound with `@ready`. */
	onReady?: () => void;
	/** Bound with `@error`. Errors are only logged in development when no handler is bound. */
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

/** A bare attribute (`<OffscreenWebGL stats />`) arrives as an empty string. */
const flag = (value: boolean | string | undefined): boolean | undefined => (value === '' ? true : (value as boolean | undefined));

export const OffscreenWebGL = defineComponent(
	<
		const V extends string = '',
		const F extends string | string[][] = '',
		const VURL extends string | undefined = undefined,
		const FURL extends string | string[][] | undefined = undefined,
	>(
		props: OffscreenWebGLProps<V, F, VURL, FURL>
	) => {
		const host = ref<HTMLElement>();
		let listeners: AbortController | undefined;

		// Start the worker during setup rather than after mount.
		if (typeof window !== 'undefined') (toRaw(props.runtime) ?? getDefaultRuntime()).prewarm();

		onMounted(() => {
			const defined = defineOffscreenWebGL();
			if (Result.isErr(defined)) {
				props.onError?.(defined.error);
				return;
			}

			const element = document.createElement(DEFAULT_TAG_NAME) as OffscreenWebGLElement;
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
			// The element diffs values, so unchanged props never reach the renderer.
			watchEffect(() => {
				element.runtime = toRaw(props.runtime) ?? null;
				element.configure({
					vertexShader: props.vertexShader,
					vertexShaderURL: props.vertexShaderURL,
					fragmentShader: copyPasses(props.fragmentShader),
					fragmentShaderURL: copyPasses(props.fragmentShaderURL),
					webgl2: flag(props.webgl2),
					refreshRate: props.refreshRate,
					disableResizeObserver: flag(props.disableResizeObserver),
					pauseWhenHidden: flag(props.pauseWhenHidden),
					stats: flag(props.stats),
					uniforms: copyUniforms(props.uniforms),
					textures: toRaw(props.textures),
					uniformStream: toRaw(props.uniformStream),
				});
			});
			host.value?.append(element);
		});
		onBeforeUnmount(() => listeners?.abort());
		return () => h('div', { ref: host, style: FILL });
	},
	{
		name: 'OffscreenWebGL',
		// Array form keeps the props generic. Boolean props are cast with `flag` instead.
		props: [
			'vertexShader',
			'vertexShaderURL',
			'fragmentShader',
			'fragmentShaderURL',
			'webgl2',
			'refreshRate',
			'disableResizeObserver',
			'pauseWhenHidden',
			'stats',
			'uniforms',
			'textures',
			'uniformStream',
			'runtime',
			'onReady',
			'onError',
		],
	}
);
