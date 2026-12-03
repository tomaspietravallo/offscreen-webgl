import { defineComponent, h, onMounted, onBeforeUnmount, ref, toRaw, watchEffect, type PropType } from 'vue';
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
};

// Copy reactive arrays before passing them to the worker; proxies cannot be structured-cloned.
function copyPasses(value: string | string[][] | undefined) {
	return Array.isArray(value) ? value.map((pass) => [...pass]) : value;
}

export const OffscreenWebGL = defineComponent({
	name: 'OffscreenWebGL',
	props: {
		vertexShader: String,
		vertexShaderURL: String,
		fragmentShader: [String, Array] as PropType<OffscreenWebGLConfig['fragmentShader']>,
		fragmentShaderURL: [String, Array] as PropType<OffscreenWebGLConfig['fragmentShaderURL']>,
		webgl2: { type: Boolean, default: undefined },
		refreshRate: Number,
		disableResizeObserver: { type: Boolean, default: undefined },
		pauseWhenHidden: { type: Boolean, default: undefined },
		stats: { type: Boolean, default: undefined },
		uniforms: Object as PropType<OffscreenWebGLConfig['uniforms']>,
		uniformStream: Object as PropType<OffscreenWebGLConfig['uniformStream']>,
		runtime: Object as PropType<Runtime>,
	},
	emits: {
		ready: () => true,
		error: (_error: OffscreenWebGLError) => true,
	},
	setup(props, { emit }) {
		const host = ref<HTMLDivElement>();
		let listeners: AbortController | undefined;
		onMounted(() => {
			const defined = defineOffscreenWebGL();
			if (defined._tag === 'Err') {
				emit('error', defined.error);
				return;
			}

			const element = document.createElement(DEFAULT_TAG_NAME) as OffscreenWebGLElement;
			const { signal } = (listeners = new AbortController());
			element.addEventListener('ready', () => emit('ready'), { signal });
			element.addEventListener('error', (event) => emit('error', event.detail), { signal });
			watchEffect(() => {
				element.runtime = toRaw(props.runtime) ?? null;
				element.configure({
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
					uniformStream: toRaw(props.uniformStream),
				});
			});
			host.value?.append(element);
		});
		onBeforeUnmount(() => listeners?.abort());
		return () => h('div', { ref: host, style: { width: '100%', height: '100%' } });
	},
});
