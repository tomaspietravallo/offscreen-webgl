<script setup lang="ts">
import { ref } from 'vue';
import { createUniformStream, OffscreenWebGL } from '@offscreen-webgl/vue';
import { blue, error, initialColor, ready, red, uniforms } from './shaders';

const shader = ref<string | string[][]>(red);
const url = ref<string[][]>();
const visible = ref(true);
const stream = createUniformStream(initialColor);

if (typeof document !== 'undefined') {
	document.addEventListener('copy', () => stream.set('u_color', [1, 1, 0]));
	document.addEventListener('cut', () => (shader.value = [[blue]]));
	document.addEventListener('paste', () => (url.value = [['/green.glsl']]));
	document.addEventListener('keydown', () => {
		url.value = undefined;
		shader.value = 'invalid shader';
	});
	document.addEventListener('keyup', () => (visible.value = false));
}
</script>

<template>
	<OffscreenWebGL
		v-if="visible"
		:fragmentShader="shader"
		:fragmentShaderURL="url"
		:uniforms="uniforms"
		:uniformStream="stream"
		@ready="ready"
		@error="error"
	/>
</template>
