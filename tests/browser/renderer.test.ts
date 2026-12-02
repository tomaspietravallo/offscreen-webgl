import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRenderer, type RendererOptions, type WebGLManager } from '../../packages/core/src/renderer/renderer';
import { createSurface } from '../../packages/core/src/renderer/surface';
import { DEFAULT_VS_SHADER } from '../../packages/core/src/defaults';
import { OffscreenWebGLError } from '../../packages/core/src/errors';
import { getOrThrow, type Result } from '../../packages/core/src/fx/result';

const create = (canvas: HTMLCanvasElement | OffscreenCanvas, options?: RendererOptions) =>
	createRenderer(getOrThrow(createSurface(canvas)), options);

const errorOf = (result: Result<unknown, OffscreenWebGLError>) => (result._tag === 'Err' ? result.error : null);

// ── Shader sources used in tests ──────────────────────────────────────────────

const SOLID_RED_FS = `
  precision highp float;
  void main() {
    gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0);
  }
`;

const UV_GRADIENT_FS = `
  precision highp float;
  uniform vec2 u_resolution;
  void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    gl_FragColor = vec4(uv.x, uv.y, 0.0, 1.0);
  }
`;

const UNIFORM_COLOR_FS = `
  precision highp float;
  uniform vec3 u_color;
  void main() {
    gl_FragColor = vec4(u_color, 1.0);
  }
`;

// Green only when every typed uniform holds the value the test uploads. Matrices are column-major.
const TYPED_UNIFORMS_FS = `
  precision highp float;
  uniform int u_count;
  uniform bool u_flag;
  uniform ivec2 u_pair;
  uniform bvec2 u_mask;
  uniform mat2 u_m2;
  uniform mat3 u_m3;
  uniform float u_weights[3];
  void main() {
    bool ok = u_count == 3 && u_flag && u_pair == ivec2(-1, 2) && u_mask == bvec2(false, true)
      && u_m2[1] == vec2(3.0, 4.0) && u_m3[2][1] == 7.0 && u_weights[2] == 0.125;
    gl_FragColor = ok ? vec4(0.0, 1.0, 0.0, 1.0) : vec4(1.0, 0.0, 0.0, 1.0);
  }
`;

const INVALID_FS = `this is not valid GLSL!`;

const UNDECLARED_FS = `
  precision highp float;
  void main() {
    gl_FragColor = vec4(missing, 1.0);
  }
`;

const UNDECLARED_VARYING_FS = `
  precision highp float;
  varying vec2 v_uv;
  void main() {
    gl_FragColor = vec4(v_uv, 0.0, 1.0);
  }
`;

// Pass 1: renders solid red into FBO_B
const PINGPONG_PASS1_FS = `
  precision highp float;
  void main() {
    gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0);
  }
`;

// Pass 2: reads FBO_B via sampler2D (unit 0 = ping texture after swap),
// uses the red channel as the blue output → canvas should be [0, 0, 255, 255]
const PINGPONG_PASS2_FS = `
  precision highp float;
  uniform sampler2D u_buffer0;
  void main() {
    float r = texture2D(u_buffer0, vec2(0.5, 0.5)).r;
    gl_FragColor = vec4(0.0, 0.0, r, 1.0);
  }
`;

// ── Helpers ───────────────────────────────────────────────────────────────────

function readPixel(gl: WebGLRenderingContext, x: number, y: number): [number, number, number, number] {
	const buf = new Uint8Array(4);
	gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
	return [buf[0], buf[1], buf[2], buf[3]];
}

/** Assert a pixel is within ±tolerance of the expected RGBA values. */
function expectPixelNear(actual: [number, number, number, number], expected: [number, number, number, number], tolerance = 2) {
	for (let i = 0; i < 4; i++) {
		expect(Math.abs(actual[i] - expected[i])).toBeLessThanOrEqual(
			tolerance,
			`channel ${i}: got ${actual[i]}, expected ${expected[i]} ±${tolerance}`
		);
	}
}

// ── Test suite ────────────────────────────────────────────────────────────────

describe('renderer (browser)', () => {
	let canvas: HTMLCanvasElement;
	let manager: WebGLManager | null = null;

	beforeAll(() => {
		// Remove canvases left over from the previous watch-mode run.
		document.querySelectorAll('[data-vitest-canvas]').forEach((el) => el.remove());
	});

	beforeEach((ctx) => {
		canvas = document.createElement('canvas');
		canvas.width = 4;
		canvas.height = 4;

		// Pre-initialise the WebGL context with preserveDrawingBuffer: true so the
		// rendered pixels stay visible after compositing (headed mode inspection).
		// WebGLManager calls getContext('webgl') with no attributes, which reuses this
		// already-created context and inherits the preserveDrawingBuffer setting.
		canvas.getContext('webgl', { preserveDrawingBuffer: true });

		// Scale each 4×4 canvas up 48× so individual pixels are visible.
		canvas.style.cssText = `
			width: 192px; height: 192px;
			image-rendering: pixelated;
			margin: 8px; outline: 1px solid #555;
			vertical-align: top;
		`;

		const wrapper = document.createElement('div');
		wrapper.setAttribute('data-vitest-canvas', ctx.task.name);
		wrapper.style.cssText = 'display: inline-block; margin: 4px; font: 11px monospace; text-align: center;';
		wrapper.appendChild(canvas);
		wrapper.appendChild(Object.assign(document.createElement('div'), { textContent: ctx.task.name }));
		document.body.appendChild(wrapper);
	});

	afterEach(() => {
		if (manager) {
			manager.destroy();
			manager = null;
		}
		// Canvas stays in the DOM — visible for inspection in headed mode.
		// Cleanup happens in the next run's beforeAll.
	});

	// Helper: create a fully-initialised manager with the given fragment shader.
	function buildManager(fs: string): WebGLManager {
		const mgr = create(canvas);
		expect(mgr.setVertexShader(DEFAULT_VS_SHADER)._tag).toBe('Ok');
		expect(mgr.setFragmentShaders([fs])._tag).toBe('Ok');
		expect(mgr.setupWholeScreenQuad()._tag).toBe('Ok');
		return mgr;
	}

	// ── Construction ────────────────────────────────────────────────────────

	it('createSurface returns ok when WebGL is available', () => {
		const surface = createSurface(canvas);
		expect(surface._tag).toBe('Ok');
	});

	// ── Solid colour render ─────────────────────────────────────────────────

	it('renders solid red and reads back [255, 0, 0, 255]', () => {
		manager = buildManager(SOLID_RED_FS);

		const paintResult = manager.paintCanvas();
		expect(paintResult._tag).toBe('Ok');

		const gl = canvas.getContext('webgl')!;
		// Sample two pixels to confirm the whole canvas is red.
		expect(readPixel(gl, 0, 0)).toEqual([255, 0, 0, 255]);
		expect(readPixel(gl, 1, 1)).toEqual([255, 0, 0, 255]);
	});

	// ── UV gradient exact pixel values ─────────────────────────────────────
	//
	// 4×4 canvas, u_resolution=[4,4].
	// gl_FragCoord uses pixel centres, so:
	//   pixel (x, y) → uv = ((x+0.5)/4, (y+0.5)/4)
	//
	//   (0,0) → uv=(0.125, 0.125) → r=g≈32,  b=0, a=255
	//   (3,0) → uv=(0.875, 0.125) → r≈223, g≈32,  b=0, a=255
	//   (0,3) → uv=(0.125, 0.875) → r≈32,  g≈223, b=0, a=255
	//   (3,3) → uv=(0.875, 0.875) → r≈223, g≈223, b=0, a=255

	it('UV gradient: correct pixel values at all four corners (±2 tolerance)', () => {
		manager = buildManager(UV_GRADIENT_FS);

		expect(manager.paintCanvas()._tag).toBe('Ok');

		const gl = canvas.getContext('webgl')!;

		// readPixels y=0 is the bottom row in WebGL clip space.
		expectPixelNear(readPixel(gl, 0, 0), [32, 32, 0, 255]); // bottom-left
		expectPixelNear(readPixel(gl, 3, 0), [223, 32, 0, 255]); // bottom-right
		expectPixelNear(readPixel(gl, 0, 3), [32, 223, 0, 255]); // top-left
		expectPixelNear(readPixel(gl, 3, 3), [223, 223, 0, 255]); // top-right
	});

	// ── Uniform updates ─────────────────────────────────────────────────────

	it('reflects built-in uniforms once per program and keeps the clock still while paused', () => {
		const gl = canvas.getContext('webgl')!;
		const lookup = vi.spyOn(gl, 'getActiveUniform');
		let now = 1000;
		const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
		const schedule = vi.fn((interval: number) => ({ interval, cancel: vi.fn() }));
		try {
			manager = create(canvas, { scheduler: { schedule } });
			getOrThrow(manager.setVertexShader(DEFAULT_VS_SHADER));
			getOrThrow(
				manager.setFragmentShaders([
					`
precision highp float;
uniform vec2 u_resolution;
uniform float u_time;
uniform int u_frame;
void main() {
	gl_FragColor = vec4(u_resolution.x / 16.0, u_time, float(u_frame) / 16.0, 1.0);
}`,
				])
			);
			getOrThrow(manager.setupWholeScreenQuad());
			expect(schedule).toHaveBeenCalledTimes(1);
			expect(lookup).toHaveBeenCalledTimes(3);
			getOrThrow(manager.paintCanvas());
			expectPixelNear(readPixel(gl, 0, 0), [64, 0, 0, 255]);

			now = 1250;
			getOrThrow(manager.paintCanvas());
			expectPixelNear(readPixel(gl, 0, 0), [64, 64, 16, 255]);
			getOrThrow(manager.setPaused(true));
			expect(schedule.mock.results[0].value.cancel).toHaveBeenCalledTimes(1);
			now = 3000;
			getOrThrow(manager.resize(8, 4));
			getOrThrow(manager.setPaused(false));
			expectPixelNear(readPixel(gl, 0, 0), [128, 64, 32, 255]);

			expect(errorOf(manager.updateUniform('u_frame', 4))?.kind).toBe('invalid-input');
			// @ts-expect-error The renderer owns these uniforms.
			expect(errorOf(manager.updateUniforms({ u_time: 0.5, u_resolution: [2, 2] }))?.kind).toBe('invalid-input');
			getOrThrow(manager.paintCanvas());
			expectPixelNear(readPixel(gl, 0, 0), [128, 64, 48, 255]);
			expect(lookup).toHaveBeenCalledTimes(3);

			const unusedClock = 'precision highp float; uniform float u_time; void main() { gl_FragColor = vec4(1.0); }';
			getOrThrow(manager.setFragmentShaders([unusedClock]));
			getOrThrow(manager.setupWholeScreenQuad());
			expect(schedule.mock.results[1].value.cancel).toHaveBeenCalledTimes(1);
			expect(schedule).toHaveBeenCalledTimes(2);
		} finally {
			clock.mockRestore();
			lookup.mockRestore();
		}
	});

	it('uniform update changes the rendered colour', () => {
		manager = buildManager(UNIFORM_COLOR_FS);

		// Render blue.
		manager.updateUniform('u_color', [0, 0, 1]);
		manager.paintCanvas();

		const gl = canvas.getContext('webgl')!;
		expect(readPixel(gl, 1, 1)).toEqual([0, 0, 255, 255]);

		// Update to green and repaint.
		manager.updateUniform('u_color', [0, 1, 0]);
		manager.paintCanvas();

		expect(readPixel(gl, 1, 1)).toEqual([0, 255, 0, 255]);
	});

	it('uniform update to red gives [255, 0, 0, 255]', () => {
		manager = buildManager(UNIFORM_COLOR_FS);

		manager.updateUniform('u_color', [1, 0, 0]);
		manager.paintCanvas();

		const gl = canvas.getContext('webgl')!;
		expect(readPixel(gl, 2, 2)).toEqual([255, 0, 0, 255]);
	});

	it('looks up uniform locations once and uploads only changed uniforms', () => {
		manager = buildManager(UNIFORM_COLOR_FS);
		const gl = canvas.getContext('webgl')!;
		manager.updateUniform('u_color', [1, 0, 0]);
		manager.updateUniform('u_unused', 1);
		manager.paintCanvas();

		const getUniformLocation = vi.spyOn(gl, 'getUniformLocation');
		const uniform3fv = vi.spyOn(gl, 'uniform3fv');
		for (let i = 0; i < 10; i++) manager.paintCanvas();
		expect(getUniformLocation).not.toHaveBeenCalled();
		expect(uniform3fv).not.toHaveBeenCalled();

		manager.updateUniform('u_color', [0, 1, 0]);
		manager.paintCanvas();
		expect(getUniformLocation).not.toHaveBeenCalled();
		expect(uniform3fv).toHaveBeenCalledTimes(1);
		expect(readPixel(gl, 1, 1)).toEqual([0, 255, 0, 255]);
	});

	it('uploads int, bool, vector, matrix and array uniforms by their declared type', () => {
		manager = buildManager(TYPED_UNIFORMS_FS);
		manager.updateUniforms({
			u_count: 3,
			u_flag: true,
			u_pair: [-1, 2],
			u_mask: [false, true],
			u_m2: [1, 2, 3, 4],
			u_m3: [0, 1, 2, 3, 4, 5, 6, 7, 8],
			u_weights: [0.5, 0.25, 0.125],
		});
		expect(manager.paintCanvas()._tag).toBe('Ok');
		const gl = canvas.getContext('webgl')!;
		expect(readPixel(gl, 1, 1)).toEqual([0, 255, 0, 255]);
		expect(manager.checkWebGLVitals()._tag).toBe('Ok');

		// Values that do not fit the declaration are skipped instead of raising GL errors.
		manager.updateUniforms({ u_count: [1, 2], u_m2: [1, 2, 3] });
		expect(manager.paintCanvas()._tag).toBe('Ok');
		expect(readPixel(gl, 1, 1)).toEqual([0, 255, 0, 255]);
		expect(manager.checkWebGLVitals()._tag).toBe('Ok');

		manager.updateUniform('u_flag', false);
		manager.paintCanvas();
		expect(readPixel(gl, 1, 1)).toEqual([255, 0, 0, 255]);
	});

	// ── Shader compilation failure ──────────────────────────────────────────

	it('setFragmentShaders returns a compile error with the compiler log for invalid GLSL', () => {
		manager = create(canvas);

		manager.setVertexShader(DEFAULT_VS_SHADER);

		const fragResult = manager.setFragmentShaders([INVALID_FS]);
		const error = errorOf(fragResult) as OffscreenWebGLError;
		expect(error).toBeInstanceOf(OffscreenWebGLError);
		expect(error.kind).toBe('compile');
		expect(error.message).toMatch(/^Fragment shader failed to compile:\nERROR: 0:1: /);
	});

	it('reports the failing pass of a multipass pipeline', () => {
		manager = create(canvas);
		manager.setVertexShader(DEFAULT_VS_SHADER);
		const error = errorOf(manager.setFragmentShaderGroups([[SOLID_RED_FS], [SOLID_RED_FS, UNDECLARED_FS]])) as OffscreenWebGLError;
		expect(error.kind).toBe('compile');
		expect(error.message).toMatch(/^Fragment shader \(group 1, pass 1\) failed to compile:\nERROR: 0:4: .*missing/);
	});

	it('returns a link error with the program log', () => {
		manager = create(canvas);
		manager.setVertexShader(DEFAULT_VS_SHADER);
		const error = errorOf(manager.setFragmentShaders([UNDECLARED_VARYING_FS])) as OffscreenWebGLError;
		expect(error.kind).toBe('link');
		expect(error.message).toMatch(/^Fragment shader failed to link:\n.*v_uv/);
	});

	it('reports vertex shader compile errors and keeps the previous shader', () => {
		manager = buildManager(SOLID_RED_FS);
		const error = errorOf(manager.setVertexShader('void main() { gl_Position = nope; }')) as OffscreenWebGLError;
		expect(error.message).toMatch(/^Vertex shader failed to compile:/);
		expect(manager.setFragmentShaders([SOLID_RED_FS])._tag).toBe('Ok');
	});

	it('reports fetch failures with the shader URL', async () => {
		manager = create(canvas);
		const url = 'http://127.0.0.1:1/missing.glsl';
		const vertex = await manager.setRemoteVertexShader(url);
		expect(errorOf(vertex)).toMatchObject({ kind: 'fetch', message: `Failed to fetch Vertex shader (${url})` });
		manager.setVertexShader(DEFAULT_VS_SHADER);
		const fragment = await manager.setRemoteFragmentShaderGroups([[url], [url]]);
		expect(errorOf(fragment)).toMatchObject({ kind: 'fetch', message: `Failed to fetch Fragment shader (group 0, pass 0, ${url})` });
	});

	it('takeStats counts paints since the last call and resets', () => {
		manager = buildManager(SOLID_RED_FS);
		manager.resize(4, 4);
		manager.paintCanvas();
		manager.paintCanvas();
		const first = getOrThrow(manager.takeStats());
		expect(first).toMatchObject({ paints: 3, paused: false, width: 4, height: 4 });
		expect(first.maxPaintMs).toBeGreaterThanOrEqual(0);
		expect(first.paintMs).toBeGreaterThanOrEqual(first.maxPaintMs);
		manager.setPaused(true);
		expect(getOrThrow(manager.takeStats())).toMatchObject({ paints: 0, paintMs: 0, maxPaintMs: 0, paused: true });
	});

	// ── checkWebGLVitals ────────────────────────────────────────────────────

	it('checkWebGLVitals returns ok after a successful render', () => {
		manager = buildManager(SOLID_RED_FS);
		manager.paintCanvas();

		const vitals = manager.checkWebGLVitals();
		expect(vitals._tag).toBe('Ok');
	});

	it('checkWebGLVitals returns err after destroy', () => {
		manager = buildManager(SOLID_RED_FS);
		manager.paintCanvas();
		manager.destroy();

		const vitals = manager.checkWebGLVitals();
		expect(vitals._tag).toBe('Err');

		// Prevent afterEach from calling destroy a second time.
		manager = null;
	});

	// ── Ping-pong FBO rendering ─────────────────────────────────────────────

	describe('Ping-pong FBO rendering', () => {
		it('two-pass pipeline: pass1→FBO red, pass2 reads FBO → canvas blue', () => {
			manager = create(canvas);

			expect(manager.setVertexShader(DEFAULT_VS_SHADER)._tag).toBe('Ok');
			expect(manager.setFragmentShaderGroups([[PINGPONG_PASS1_FS], [PINGPONG_PASS2_FS]])._tag).toBe('Ok');
			expect(manager.setupWholeScreenQuad()._tag).toBe('Ok');

			// resize creates the FBOs (usesPingPongGroups=true) and calls paintCanvas internally
			expect(manager.resize(4, 4)._tag).toBe('Ok');

			const gl = canvas.getContext('webgl')!;
			expect(readPixel(gl, 1, 1)).toEqual([0, 0, 255, 255]);
			expect(readPixel(gl, 2, 2)).toEqual([0, 0, 255, 255]);
		});
	});

	it('defers setup while the context is lost and rebuilds everything on restore', async () => {
		const offscreen = new OffscreenCanvas(4, 4);
		manager = create(offscreen);
		manager.setVertexShader(DEFAULT_VS_SHADER);
		manager.setFragmentShaders([UNIFORM_COLOR_FS]);
		manager.setupWholeScreenQuad();
		manager.updateUniform('u_color', [1, 0, 0]);
		expect(manager.resize(4, 4)._tag).toBe('Ok');
		const gl = offscreen.getContext('webgl')!;
		const extension = gl.getExtension('WEBGL_lose_context')!;
		const lost = new Promise((resolve) =>
			offscreen.addEventListener('webglcontextlost', (event) => resolve(event.preventDefault()), { once: true })
		);
		extension.loseContext();
		await lost;
		await new Promise((resolve) => setTimeout(resolve));

		expect(manager.setFragmentShaderGroups([[PINGPONG_PASS1_FS], [PINGPONG_PASS2_FS]])._tag).toBe('Ok');
		expect(manager.setupWholeScreenQuad()._tag).toBe('Ok');
		expect(manager.resize(4, 4)._tag).toBe('Ok');
		expect(manager.paintCanvas()._tag).toBe('Ok');

		const restored = new Promise((resolve) => offscreen.addEventListener('webglcontextrestored', resolve, { once: true }));
		extension.restoreContext();
		await restored;
		expect(manager.restoreContext()._tag).toBe('Ok');
		expect(readPixel(gl, 1, 1)).toEqual([0, 0, 255, 255]);

		expect(manager.setFragmentShaders([UNIFORM_COLOR_FS])._tag).toBe('Ok');
		expect(manager.setupWholeScreenQuad()._tag).toBe('Ok');
		expect(manager.paintCanvas()._tag).toBe('Ok');
		expect(readPixel(gl, 1, 1)).toEqual([255, 0, 0, 255]);
	});
});
