<script lang="ts">
	import { createUniformStream, OffscreenWebGL } from '@offscreen-webgl/svelte';
	import { blue, error, initialColor, ready, red, uniforms } from './shaders';

	let shader = $state<string | string[][]>(red);
	let url = $state<string[][]>();
	let visible = $state(true);
	const stream = createUniformStream(initialColor);
</script>

<svelte:document
	oncopy={() => stream.set('u_color', [1, 1, 0])}
	oncut={() => (shader = [[blue]])}
	onpaste={() => (url = [['/green.glsl']])}
	onkeydown={() => {
		url = undefined;
		shader = 'invalid shader';
	}}
	onkeyup={() => (visible = false)}
/>

{#if visible}
	<OffscreenWebGL fragmentShader={shader} fragmentShaderURL={url} {uniforms} uniformStream={stream} onReady={ready} onError={error} />
{/if}
