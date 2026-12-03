import { createEffect, createSignal, onCleanup } from 'solid-js';
import { dynamic } from '@solidjs/web';
import {
	DEFAULT_TAG_NAME,
	defineOffscreenWebGL,
	type OffscreenWebGLConfig,
	type OffscreenWebGLElement,
	type OffscreenWebGLError,
	type Runtime,
	type UniformComponent,
} from '@offscreen-webgl/core';
export { createRuntime, createUniformStream, OffscreenWebGLError } from '@offscreen-webgl/core';
export type { Runtime, RuntimeMode, UniformRecord, UniformStream } from '@offscreen-webgl/core';

export type OffscreenWebGLProps = Partial<OffscreenWebGLConfig> & {
	runtime?: Runtime;
	onReady?: () => void;
	onError?: (error: OffscreenWebGLError) => void;
};

// Copy reactive arrays before passing them to the worker; proxies cannot be structured-cloned.
function copyPasses(value: string | string[][] | undefined) {
	return Array.isArray(value) ? value.map((pass) => [...pass]) : value;
}

export function OffscreenWebGL(props: OffscreenWebGLProps) {
	const [host, setHost] = createSignal<HTMLDivElement>();
	let element: OffscreenWebGLElement | undefined;
	let listeners: AbortController | undefined;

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
				uniforms:
					props.uniforms &&
					Object.fromEntries(
						Object.entries(props.uniforms).map(([name, value]) => [
							name,
							Array.isArray(value) ? Array.from(value as UniformComponent[]) : value,
						])
					),
				uniformStream: props.uniformStream,
			},
		}),
		({ host, runtime, config }) => {
			if (!host) return;
			if (!element) {
				const defined = defineOffscreenWebGL();
				if (defined._tag === 'Err') {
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
			element.runtime = runtime ?? null;
			element.configure(config);
			if (element.parentNode !== host) host.append(element);
		}
	);

	const Host = dynamic(() => 'div');
	return Host({ ref: setHost, style: { width: '100%', height: '100%' } });
}
