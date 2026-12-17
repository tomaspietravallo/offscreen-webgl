/** Thin, Result-returning wrappers around raw WebGL calls. No state lives here. */
import { OffscreenWebGLError, shaderLabel, type ShaderDetails } from '../errors';
import { err, ok, type Result } from '../fx/result';

export type GL = WebGLRenderingContext | WebGL2RenderingContext;

const lostOr = (gl: GL, kind: 'compile' | 'link' | 'invalid-state') => (gl.isContextLost() ? 'context-lost' : kind);

export function compileShader(gl: GL, type: number, source: string, details: ShaderDetails = {}): Result<WebGLShader, OffscreenWebGLError> {
	const stage = type === gl.VERTEX_SHADER ? 'vertex' : 'fragment';
	const shader = gl.createShader(type);
	if (!shader) return err(new OffscreenWebGLError(lostOr(gl, 'compile'), `Failed to create ${shaderLabel(stage, details)}`));

	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return ok(shader);

	const log = (gl.getShaderInfoLog(shader) || '').trim();
	gl.deleteShader(shader);
	return err(new OffscreenWebGLError('compile', `${shaderLabel(stage, details)} failed to compile:\n${log}`));
}

export function linkProgram(
	gl: GL,
	vertex: WebGLShader,
	fragment: WebGLShader,
	details: ShaderDetails = {}
): Result<WebGLProgram, OffscreenWebGLError> {
	const program = gl.createProgram();
	if (!program) return err(new OffscreenWebGLError(lostOr(gl, 'link'), 'Failed to create WebGL program'));
	gl.attachShader(program, vertex);
	gl.attachShader(program, fragment);
	gl.linkProgram(program);
	if (gl.getProgramParameter(program, gl.LINK_STATUS)) return ok(program);

	const log = (gl.getProgramInfoLog(program) || '').trim();
	gl.deleteProgram(program);
	return err(new OffscreenWebGLError('link', `${shaderLabel('fragment', details)} failed to link:\n${log}`));
}

// prettier-ignore
const QUAD_VERTICES = new Float32Array([
	-1.0, 1.0, 0.0,
	1.0, 1.0, 0.0,
	1.0, -1.0, 0.0,
	-1.0, -1.0, 0.0,
]);

export function createQuadBuffer(gl: GL, program: WebGLProgram): Result<WebGLBuffer, OffscreenWebGLError> {
	const buffer = gl.createBuffer();
	if (!buffer) return err(new OffscreenWebGLError(lostOr(gl, 'invalid-state'), 'Failed to create the quad vertex buffer'));
	const position = gl.getAttribLocation(program, 'v_position');
	gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
	gl.bufferData(gl.ARRAY_BUFFER, QUAD_VERTICES, gl.STATIC_DRAW);
	gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 0, 0);
	gl.enableVertexAttribArray(position);
	return ok(buffer);
}

// ── Uniforms ─────────────────────────────────────────────────────────────────

export interface UniformSlot {
	readonly location: WebGLUniformLocation;
	readonly type: number;
	readonly isArray: boolean;
	/** Array length, 1 for non-arrays. */
	readonly size: number;
}

type Data = number[];
type Setter = readonly [components: number, set: (gl: GL, location: WebGLUniformLocation, data: Data) => void];
const gl2 = (gl: GL) => gl as WebGL2RenderingContext;

// Keyed by GL type enum. Every type not listed is a sampler, set with one int.
// prettier-ignore
const SETTERS: Record<number, Setter> = {
	0x1406: [1, (gl, l, d) => gl.uniform1fv(l, d)], // FLOAT
	0x8b50: [2, (gl, l, d) => gl.uniform2fv(l, d)], // FLOAT_VEC2
	0x8b51: [3, (gl, l, d) => gl.uniform3fv(l, d)], // FLOAT_VEC3
	0x8b52: [4, (gl, l, d) => gl.uniform4fv(l, d)], // FLOAT_VEC4
	0x1404: [1, (gl, l, d) => gl.uniform1iv(l, d)], // INT
	0x8b53: [2, (gl, l, d) => gl.uniform2iv(l, d)], // INT_VEC2
	0x8b54: [3, (gl, l, d) => gl.uniform3iv(l, d)], // INT_VEC3
	0x8b55: [4, (gl, l, d) => gl.uniform4iv(l, d)], // INT_VEC4
	0x8b56: [1, (gl, l, d) => gl.uniform1iv(l, d)], // BOOL
	0x8b57: [2, (gl, l, d) => gl.uniform2iv(l, d)], // BOOL_VEC2
	0x8b58: [3, (gl, l, d) => gl.uniform3iv(l, d)], // BOOL_VEC3
	0x8b59: [4, (gl, l, d) => gl.uniform4iv(l, d)], // BOOL_VEC4
	0x1405: [1, (gl, l, d) => gl2(gl).uniform1uiv(l, d)], // UNSIGNED_INT
	0x8dc6: [2, (gl, l, d) => gl2(gl).uniform2uiv(l, d)], // UNSIGNED_INT_VEC2
	0x8dc7: [3, (gl, l, d) => gl2(gl).uniform3uiv(l, d)], // UNSIGNED_INT_VEC3
	0x8dc8: [4, (gl, l, d) => gl2(gl).uniform4uiv(l, d)], // UNSIGNED_INT_VEC4
	0x8b5a: [4, (gl, l, d) => gl.uniformMatrix2fv(l, false, d)], // FLOAT_MAT2
	0x8b5b: [9, (gl, l, d) => gl.uniformMatrix3fv(l, false, d)], // FLOAT_MAT3
	0x8b5c: [16, (gl, l, d) => gl.uniformMatrix4fv(l, false, d)], // FLOAT_MAT4
	0x8b65: [6, (gl, l, d) => gl2(gl).uniformMatrix2x3fv(l, false, d)], // FLOAT_MAT2x3
	0x8b66: [8, (gl, l, d) => gl2(gl).uniformMatrix2x4fv(l, false, d)], // FLOAT_MAT2x4
	0x8b67: [6, (gl, l, d) => gl2(gl).uniformMatrix3x2fv(l, false, d)], // FLOAT_MAT3x2
	0x8b68: [12, (gl, l, d) => gl2(gl).uniformMatrix3x4fv(l, false, d)], // FLOAT_MAT3x4
	0x8b69: [8, (gl, l, d) => gl2(gl).uniformMatrix4x2fv(l, false, d)], // FLOAT_MAT4x2
	0x8b6a: [12, (gl, l, d) => gl2(gl).uniformMatrix4x3fv(l, false, d)], // FLOAT_MAT4x3
};
const SAMPLER: Setter = [1, (gl, l, d) => gl.uniform1iv(l, d)];

/** The program's active uniforms by name. Arrays are listed under their bare name (`u_x`, not `u_x[0]`). */
export function activeUniforms(gl: GL, program: WebGLProgram): Map<string, UniformSlot> {
	const slots = new Map<string, UniformSlot>();
	const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
	for (let index = 0; index < count; index++) {
		const info = gl.getActiveUniform(program, index);
		const location = info && gl.getUniformLocation(program, info.name);
		if (info && location) {
			const isArray = info.name.endsWith('[0]');
			const name = isArray ? info.name.slice(0, -3) : info.name;
			slots.set(name, { location, type: info.type, size: info.size, isArray });
		}
	}
	return slots;
}

/**
 * Uploads a uniform with the call matching its declared type. Matrices are column-major; arrays are
 * flat. Booleans become 0 or 1. Values whose length does not fit the declaration are ignored.
 */
export function setUniform(gl: GL, slot: UniformSlot, value: number | boolean | readonly (number | boolean)[]): void {
	const [components, set] = SETTERS[slot.type] ?? SAMPLER;
	const data = typeof value === 'object' ? value.map(Number) : [Number(value)];
	if (!data.length || data.length % components !== 0 || data.length > components * slot.size) return;
	set(gl, slot.location, data);
}

/** Runs `draw` with the scissor test restricted to the given size, then restores the previous state. */
export function withScissor<A>(gl: GL, width: number, height: number, draw: () => A): A {
	const enabled = gl.isEnabled(gl.SCISSOR_TEST);
	const box = gl.getParameter(gl.SCISSOR_BOX) as Int32Array;
	gl.enable(gl.SCISSOR_TEST);
	gl.scissor(0, 0, width, height);
	try {
		return draw();
	} finally {
		if (!enabled) gl.disable(gl.SCISSOR_TEST);
		gl.scissor(box[0], box[1], box[2], box[3]);
	}
}

// ── Framebuffers ─────────────────────────────────────────────────────────────

export interface Framebuffer {
	readonly framebuffer: WebGLFramebuffer;
	readonly texture: WebGLTexture;
}

function allocateTexture(
	gl: GL,
	target: Framebuffer,
	width: number,
	height: number,
	hdr: boolean
): Result<Framebuffer, OffscreenWebGLError> {
	const { RGBA16F, HALF_FLOAT } = gl as WebGL2RenderingContext;
	const internalFormat = hdr ? RGBA16F : gl.RGBA;
	const type = hdr ? HALF_FLOAT : gl.UNSIGNED_BYTE;
	gl.bindTexture(gl.TEXTURE_2D, target.texture);
	gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, gl.RGBA, type, null);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
	gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
	gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
	const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
	gl.bindFramebuffer(gl.FRAMEBUFFER, null);
	return complete ? ok(target) : err(new OffscreenWebGLError(lostOr(gl, 'invalid-state'), 'Framebuffer is not complete'));
}

export const destroyFramebuffer = (gl: GL, target: Framebuffer): void => {
	gl.deleteFramebuffer(target.framebuffer);
	gl.deleteTexture(target.texture);
};

export function createFramebuffer(gl: GL, width: number, height: number, hdr = false): Result<Framebuffer, OffscreenWebGLError> {
	const framebuffer = gl.createFramebuffer();
	const texture = gl.createTexture();
	if (!framebuffer || !texture) {
		if (framebuffer) gl.deleteFramebuffer(framebuffer);
		if (texture) gl.deleteTexture(texture);
		return err(new OffscreenWebGLError(lostOr(gl, 'invalid-state'), 'Failed to create a framebuffer'));
	}
	const target = { framebuffer, texture };
	const result = allocateTexture(gl, target, width, height, hdr);
	if (result._tag === 'Err') destroyFramebuffer(gl, target);
	return result;
}

export const resizeFramebuffer = (
	gl: GL,
	target: Framebuffer,
	width: number,
	height: number,
	hdr = false
): Result<Framebuffer, OffscreenWebGLError> => allocateTexture(gl, target, width, height, hdr);
