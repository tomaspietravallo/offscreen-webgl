<script
	lang="ts"
	generics="const V extends string = '', const F extends string | string[][] = '', const VURL extends string | undefined = undefined, const FURL extends string | string[][] | undefined = undefined"
>
	import { onMount, untrack } from 'svelte';
	import {
		DEFAULT_TAG_NAME,
		defineOffscreenWebGL,
		getDefaultRuntime,
		Result,
		type OffscreenWebGLElement,
		type UniformRecord,
		type UniformValue,
		type WebGLUniformName,
	} from '@offscreen-webgl/core';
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
		textures,
		uniformStream,
		runtime,
		onReady,
		onError,
	}: OffscreenWebGLProps<V, F, VURL, FURL> = $props();
	let host: HTMLDivElement;
	let element = $state.raw<OffscreenWebGLElement>();

	/** Copies arrays so `$state` proxies are never sent to the worker and later mutation is detected. */
	function copyPasses(value: string | string[][] | undefined) {
		return Array.isArray(value) ? value.map((pass) => [...pass]) : value;
	}

	function copyUniforms(uniforms: object | undefined): UniformRecord | undefined {
		if (!uniforms) return undefined;
		const copy: UniformRecord = {};
		for (const [name, value] of Object.entries(uniforms) as [WebGLUniformName, UniformValue][]) copy[name] = Array.isArray(value) ? [...value] : value;
		return copy;
	}

	// Start the worker during setup rather than after mount.
	if (typeof window !== 'undefined') untrack(() => (runtime ?? getDefaultRuntime()).prewarm());

	onMount(() => {
		const defined = defineOffscreenWebGL();
		if (Result.isErr(defined)) {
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

	// The element diffs values, so unchanged props never reach the renderer.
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
			uniforms: copyUniforms(uniforms),
			textures,
			uniformStream,
		});
		if (element.parentNode !== host) host.append(element);
	});
</script>

<div bind:this={host} style:display="block" style:width="100%" style:height="100%"></div>
