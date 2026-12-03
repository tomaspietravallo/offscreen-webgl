<script setup lang="ts">
import { OffscreenWebGL, type OffscreenWebGLError } from '@offscreen-webgl/vue';
import { dynamic, fragment, vertex } from './shaders';

const onError = (error: OffscreenWebGLError) => error.kind;
</script>

<template>
	<OffscreenWebGL :fragmentShader="fragment" :uniforms="{ u_color: [1, 0, 0], u_gain: 1 }" @error="onError" @ready="() => {}" />
	<OffscreenWebGL :vertexShader="vertex" :fragmentShader="fragment" :uniforms="{ u_offset: [1, 2], u_gain: 1 }" />
	<OffscreenWebGL :fragmentShader="[['uniform float u_a;', 'uniform vec2 u_b;']]" :uniforms="{ u_a: 1, u_b: [1, 2] }" />
	<OffscreenWebGL fragmentShaderURL="shader.glsl" :uniforms="{ u_any: [1, 2] }" />
	<OffscreenWebGL :fragmentShader="dynamic" :uniforms="{ u_any: 1 }" />
	<!-- @vue-expect-error wrong vector length -->
	<OffscreenWebGL :fragmentShader="fragment" :uniforms="{ u_color: [1, 0] }" />
	<!-- @vue-expect-error misspelled uniform -->
	<OffscreenWebGL :fragmentShader="fragment" :uniforms="{ u_colour: [1, 0, 0] }" />
	<!-- @vue-expect-error managed uniform -->
	<OffscreenWebGL :fragmentShader="fragment" :uniforms="{ u_time: 1 }" />
</template>
