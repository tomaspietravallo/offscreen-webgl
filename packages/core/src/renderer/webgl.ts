/** Thin, Result-returning wrappers around raw WebGL calls. No state lives here. */
import { OffscreenWebGLError, shaderLabel, type ShaderDetails } from '../errors';
import { err, ok, type Result } from '../fx/result';

export type GL = WebGLRenderingContext;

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

/** Uploads a float or vec2/3/4 uniform. Values with no components are ignored. */
export function setFloatUniform(gl: GL, location: WebGLUniformLocation, value: number | readonly number[]): void {
	const [x, y, z, w] = typeof value === 'number' ? [value] : value;
	switch (typeof value === 'number' ? 1 : value.length) {
		case 1:
			return gl.uniform1f(location, x);
		case 2:
			return gl.uniform2f(location, x, y);
		case 3:
			return gl.uniform3f(location, x, y, z);
		case 4:
			return gl.uniform4f(location, x, y, z, w);
	}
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

function allocateTexture(gl: GL, target: Framebuffer, width: number, height: number): Result<Framebuffer, OffscreenWebGLError> {
	gl.bindTexture(gl.TEXTURE_2D, target.texture);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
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

export function createFramebuffer(gl: GL, width: number, height: number): Result<Framebuffer, OffscreenWebGLError> {
	const framebuffer = gl.createFramebuffer();
	const texture = gl.createTexture();
	if (!framebuffer || !texture) {
		if (framebuffer) gl.deleteFramebuffer(framebuffer);
		if (texture) gl.deleteTexture(texture);
		return err(new OffscreenWebGLError(lostOr(gl, 'invalid-state'), 'Failed to create a framebuffer'));
	}
	const target = { framebuffer, texture };
	const result = allocateTexture(gl, target, width, height);
	if (result._tag === 'Err') destroyFramebuffer(gl, target);
	return result;
}

export const resizeFramebuffer = (gl: GL, target: Framebuffer, width: number, height: number): Result<Framebuffer, OffscreenWebGLError> =>
	allocateTexture(gl, target, width, height);
