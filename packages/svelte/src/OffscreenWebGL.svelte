<script lang="ts">
	import { onMount } from 'svelte';
	import { DEFAULT_TAG_NAME, defineOffscreenWebGL, type OffscreenWebGLElement, type UniformComponent } from '@offscreen-webgl/core';
	import type { OffscreenWebGLProps } from './props.js';

	let {
		vertexShader,
		vertexShaderURL,
		fragmentShader,
		fragmentShaderURL,
		webgl2,
		refreshRate,
		disableResizeObserver,
		pauseWhenHidden,
		stats,
		uniforms,
		uniformStream,
		runtime,
		onReady,
		onError,
	}: OffscreenWebGLProps = $props();
	let host: HTMLDivElement;
	let element = $state.raw<OffscreenWebGLElement>();

	// Copy reactive arrays before passing them to the worker; proxies cannot be structured-cloned.
	function copyPasses(value: string | string[][] | undefined) {
		return Array.isArray(value) ? value.map((pass) => [...pass]) : value;
	}

	onMount(() => {
		const defined = defineOffscreenWebGL();
		if (defined._tag === 'Err') {
			onError?.(defined.error);
			return;
		}

		const target = document.createElement(DEFAULT_TAG_NAME) as OffscreenWebGLElement;
		const listeners = new AbortController();
		const { signal } = listeners;
		target.addEventListener('ready', () => onReady?.(), { signal });
		target.addEventListener(
			'error',
			(event) => {
				if (!onError) return;
				event.preventDefault();
				onError(event.detail);
			},
			{ signal }
		);
		element = target;
		return () => listeners.abort();
	});

	$effect(() => {
		if (!element) return;
		element.runtime = runtime ?? null;
		element.configure({
			vertexShader,
			vertexShaderURL,
			fragmentShader: copyPasses(fragmentShader),
			fragmentShaderURL: copyPasses(fragmentShaderURL),
			webgl2,
			refreshRate,
			disableResizeObserver,
			pauseWhenHidden,
			stats,
			uniforms:
				uniforms &&
				Object.fromEntries(
					Object.entries(uniforms).map(([name, value]) => [name, Array.isArray(value) ? Array.from(value as UniformComponent[]) : value])
				),
			uniformStream,
		});
		if (element.parentNode !== host) host.append(element);
	});
</script>

<div bind:this={host} style:width="100%" style:height="100%"></div>
