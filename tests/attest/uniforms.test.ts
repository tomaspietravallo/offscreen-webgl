import { attest } from '@ark/attest';
import { it } from 'vitest';
import type { UniformsOfSource } from '../../packages/core/src';

type DynamicUniforms = {
	[name: `u_${string}`]: number | boolean | readonly (number | boolean)[] | undefined;
	u_resolution?: never;
	u_time?: never;
	u_frame?: never;
};

it('infers the exact types of supported uniforms', () => {
	type Uniforms = UniformsOfSource<`uniform vec3 u_color; uniform float u_opacity;`>;
	attest<{ u_color?: readonly [number, number, number]; u_opacity?: number }>({} as Uniforms);
});

it('ignores declarations inside comments', () => {
	type Uniforms = UniformsOfSource<`// uniform float u_fake;\nuniform vec2 u_real;`>;
	attest<{ u_real?: readonly [number, number] }>({} as Uniforms);
});

it('uses broad props for partially dynamic source', () => {
	type Uniforms = UniformsOfSource<`// ${string}`>;
	attest<DynamicUniforms>({} as Uniforms);
});

it('offers inferred uniform names as completions', () => {
	type Uniforms = UniformsOfSource<`uniform vec3 u_color; uniform float u_opacity;`>;
	// The partial key represents what a user has typed in the editor.
	// @ts-expect-error partial key is intentionally incomplete
	// prettier-ignore
	attest({ 'u_': 1 } as Uniforms).completions({ u_: ['u_color', 'u_opacity'] });
});

it('infers GLSL ES 3.00 sources after a leading #version line', () => {
	type Uniforms = UniformsOfSource<`// header\n#version 300 es\nprecision highp float;\nuniform uint u_mask;\nout vec4 color;`>;
	attest<{ u_mask?: number }>({} as Uniforms);
});

it('infers int, bool, vector, matrix and array uniforms', () => {
	type Uniforms =
		UniformsOfSource<`uniform int u_i; uniform bool u_b; uniform bvec2 u_bv; uniform ivec2 u_iv; uniform mat2 u_m; uniform mat2x3 u_m23; uniform vec2 u_a[3]; uniform bool u_ba[2];`>;
	attest<{
		u_i?: number;
		u_b?: boolean | number;
		u_bv?: readonly [boolean | number, boolean | number];
		u_iv?: readonly [number, number];
		u_m?: readonly [number, number, number, number];
		u_m23?: readonly [number, number, number, number, number, number];
		u_a?: readonly number[];
		u_ba?: readonly (boolean | number)[];
	}>({} as Uniforms);
});

it('uses broad props for other preprocessor directives', () => {
	type Uniforms = UniformsOfSource<`#version 300 es\n#define N 2\nuniform float u_a;`>;
	attest<DynamicUniforms>({} as Uniforms);
});
