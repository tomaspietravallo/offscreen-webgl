/**
 * The renderer owns the GPU resources for one `<offscreen-webgl>` and draws them into a shared
 * surface. It is built from a closure instead of a class: the only state is the `state` record
 * below, every operation that can fail returns a `Result`, and nothing is static.
 *
 * The returned object is the `manager` handed to user `f_*` callbacks, so its methods are public API.
 */
import { OffscreenWebGLError, shaderLabel, type ShaderDetails, type ShaderStage } from '../errors';
import { createFrameScheduler, type FrameScheduler, type FrameTask } from '../frame-scheduler';
import { createUniformStreamReader, type SharedUniformStream } from '../uniform-stream';
import { cloneUniform, type UniformRecord, type UniformValue, type WebGLUniformName } from '../uniforms';
import { all, err, isErr, ok, unit, type Result } from '../fx/result';
import type { Surface, SurfaceClaim } from './surface';
import {
	compileShader,
	createFramebuffer,
	createQuadBuffer,
	destroyFramebuffer,
	linkProgram,
	resizeFramebuffer,
	setFloatUniform,
	withScissor,
	type Framebuffer,
	type GL,
} from './webgl';

export type { WebGLUniformName } from '../uniforms';
export type RunOnWorkerContextFnName = `f_${string}`;
export type RunOnWorkerContextFn<T = unknown> = (manager: WebGLManager, frame: number, timeElapsed: number) => T;

type Outcome = Result<void, OffscreenWebGLError>;

/** The renderer API available inside `f_*` callbacks and over the worker protocol. */
export interface WebGLManager {
	/** The shared surface this renderer draws into. */
	readonly surface: Surface;
	setVertexShader(source: string): Outcome;
	setFragmentShaders(sources: string[]): Outcome;
	setFragmentShaderGroups(groups: string[][]): Outcome;
	setRemoteVertexShader(url: string): Promise<Outcome>;
	setRemoteFragmentShaders(urls: string | string[]): Promise<Outcome>;
	setRemoteFragmentShaderGroups(urlGroups: string[][]): Promise<Outcome>;
	setupWholeScreenQuad(): Outcome;
	updateUniform(uniform: WebGLUniformName, value: UniformValue): Outcome;
	updateUniforms(values: UniformRecord): Outcome;
	setUniformStream(stream: SharedUniformStream | null): Outcome;
	paintCanvas(): Outcome;
	resize(width: number, height: number): Outcome;
	setFrameRate(frameRate: number): Outcome;
	setPaused(paused: boolean): Outcome;
	restoreContext(): Outcome;
	checkWebGLVitals(): Outcome;
	destroy(): Outcome;
	/** Paint counters since the last call (which resets them), plus the current state. */
	takeStats(): Result<RendererStats, OffscreenWebGLError>;
	/** Throws if the renderer was destroyed. */
	getGLContext(): GL;
	/** The program of the final pass. Throws if no program is linked. */
	getProgram(): WebGLProgram;
	runOnContext(key: string, fn: RunOnWorkerContextFn, onEachFrame?: boolean): unknown;
}

/** Methods that may be invoked by name through the worker protocol. */
export const REMOTE_METHODS = [
	'setVertexShader',
	'setFragmentShaders',
	'setFragmentShaderGroups',
	'setRemoteVertexShader',
	'setRemoteFragmentShaders',
	'setRemoteFragmentShaderGroups',
	'setupWholeScreenQuad',
	'updateUniform',
	'updateUniforms',
	'setUniformStream',
	'paintCanvas',
	'resize',
	'setFrameRate',
	'setPaused',
	'restoreContext',
	'checkWebGLVitals',
	'destroy',
	'takeStats',
] as const satisfies readonly (keyof WebGLManager)[];

export type RemoteMethod = (typeof REMOTE_METHODS)[number];

/** The engine's handle on a renderer: the manager plus the clock control that offline capture needs. */
export interface Renderer extends WebGLManager {
	/** Takes the clock off the live frame loop (true), then resumes it where it left off (false). */
	hold(held: boolean): void;
	/** Runs the `f_each*` callbacks at a fixed clock, awaiting them, then paints. */
	renderFrame(frame: number, timeElapsed: number): Promise<Outcome>;
}

export const isRemoteMethod = (name: string): name is RemoteMethod => (REMOTE_METHODS as readonly string[]).includes(name);

export const DEFAULT_FRAME_RATE = 30;

export interface RendererStats {
	paints: number;
	paintMs: number;
	maxPaintMs: number;
	paused: boolean;
	width: number;
	height: number;
}

export interface RendererOptions {
	width?: number;
	height?: number;
	/** Called after every successful paint with the painted size. */
	onPaint?: (width: number, height: number) => void;
	/** Receives asynchronous failures (frame callbacks, paints inside the frame loop). */
	onError?: (error: OffscreenWebGLError) => void;
	scheduler?: FrameScheduler;
	fetch?: (url: string) => Promise<Response>;
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
	!!value && typeof (value as PromiseLike<unknown>).then === 'function';

const isMultipass = (groups: readonly (readonly unknown[])[]) => groups.length > 1 || groups.some((group) => group.length > 1);

const detailsFor = (multipass: boolean, group: number, pass: number, url?: string): ShaderDetails => ({
	...(multipass ? { group, pass } : {}),
	...(url ? { url } : {}),
});

const invalidState = (message: string) => err(new OffscreenWebGLError('invalid-state', message));
const invalidInput = (message: string) => err(new OffscreenWebGLError('invalid-input', message));

async function fetchShaderSource(
	fetcher: (url: string) => Promise<Response>,
	url: string,
	stage: ShaderStage,
	details: ShaderDetails = {}
): Promise<Result<string, OffscreenWebGLError>> {
	const label = shaderLabel(stage, { ...details, url });
	try {
		const response = await fetcher(url);
		if (response.ok) return ok(await response.text());
		return err(new OffscreenWebGLError('fetch', `Failed to fetch ${label}: HTTP ${response.status} ${response.statusText}`.trim()));
	} catch (cause) {
		return err(new OffscreenWebGLError('fetch', `Failed to fetch ${label}`, cause));
	}
}

interface Compiled {
	readonly shaders: WebGLShader[][];
	readonly programs: WebGLProgram[][];
}

function compileGroups(gl: GL, vertex: WebGLShader, sources: string[][], urls?: string[][]): Result<Compiled, OffscreenWebGLError> {
	const multipass = isMultipass(sources);
	const shaders: WebGLShader[][] = [];
	const programs: WebGLProgram[][] = [];
	const release = () => {
		shaders.forEach((group) => group.forEach((shader) => gl.deleteShader(shader)));
		programs.forEach((group) => group.forEach((program) => gl.deleteProgram(program)));
	};
	for (let group = 0; group < sources.length; group++) {
		shaders.push([]);
		programs.push([]);
		for (let pass = 0; pass < sources[group].length; pass++) {
			const details = detailsFor(multipass, group, pass, urls?.[group]?.[pass]);
			const shader = compileShader(gl, gl.FRAGMENT_SHADER, sources[group][pass], details);
			if (isErr(shader)) return (release(), shader);
			shaders[group].push(shader.value);
			const program = linkProgram(gl, vertex, shader.value, details);
			if (isErr(program)) return (release(), program);
			programs[group].push(program.value);
		}
	}
	return ok({ shaders, programs });
}

// ── State ────────────────────────────────────────────────────────────────────

interface Sources {
	vertex: { source: string; url?: string } | null;
	fragment: { sources: string[][]; urls?: string[][] } | null;
}

/** GPU handles. All of them become invalid together when the context is lost. */
interface Gpu {
	vertex: WebGLShader | null;
	compiled: Compiled | null;
	quads: Map<WebGLProgram, WebGLBuffer>;
	framebuffers: readonly [Framebuffer, Framebuffer] | null;
	locations: Map<WebGLProgram, Map<WebGLUniformName, WebGLUniformLocation | null>>;
	positions: Map<WebGLProgram, number>;
	applied: Map<WebGLProgram, Map<WebGLUniformName, number>>;
}

const emptyGpu = (): Gpu => ({
	vertex: null,
	compiled: null,
	quads: new Map(),
	framebuffers: null,
	locations: new Map(),
	positions: new Map(),
	applied: new Map(),
});

interface Clock {
	frame: number;
	timeElapsed: number;
	startTime: number | null;
	pausedAt: number | null;
	frameInterval: number | null;
	task: FrameTask | null;
}

export function createRenderer(surface: Surface, options: RendererOptions = {}): Renderer {
	const scheduler = options.scheduler ?? createFrameScheduler();
	const fetcher = options.fetch ?? ((url: string) => fetch(url));
	const gl = surface.gl;

	let destroyed = false;
	let size: [number, number] = [options.width ?? surface.canvas.width, options.height ?? surface.canvas.height];
	let sources: Sources = { vertex: null, fragment: null };
	let gpu = emptyGpu();
	let quadRequested = false;
	const uniforms = { values: {} as UniformRecord, versions: new Map<WebGLUniformName, number>(), version: 0 };
	const stats = { paints: 0, paintMs: 0, maxPaintMs: 0 };
	const clock: Clock = { frame: 0, timeElapsed: 0, startTime: null, pausedAt: null, frameInterval: null, task: null };
	let held: { frame: number; timeElapsed: number; at: number; running: boolean } | null = null;
	const frameCallbacks = new Map<string, RunOnWorkerContextFn>();
	const reported = new Map<string, string>();
	let readStream: (() => UniformRecord | null) | null = null;
	let streamNeedsPaint = false;
	const claim: SurfaceClaim = surface.claim({ width: size[0], height: size[1], active: false });

	const isLost = () => destroyed || gl.isContextLost();
	const usesPingPong = () => !!sources.fragment && isMultipass(sources.fragment.sources);
	const syncClaim = () => claim.update({ width: size[0], height: size[1], active: !!gpu.compiled });

	const reportOnce = (key: string, error: OffscreenWebGLError) => {
		const signature = `${error.message}:${error.cause instanceof Error ? error.cause.message : String(error.cause)}`;
		if (reported.get(key) === signature) return;
		reported.set(key, signature);
		options.onError?.(error);
	};

	// ── GPU resource management ──

	const releasePrograms = () => {
		gpu.compiled?.shaders.forEach((group) => group.forEach((shader) => gl.deleteShader(shader)));
		gpu.compiled?.programs.forEach((group) => group.forEach((program) => gl.deleteProgram(program)));
		gpu.quads.forEach((buffer) => gl.deleteBuffer(buffer));
		gpu = { ...gpu, compiled: null, quads: new Map(), locations: new Map(), positions: new Map(), applied: new Map() };
		quadRequested = false;
	};

	const applyVertexShader = (source: string, url?: string): Outcome => {
		if (!isLost()) {
			const shader = compileShader(gl, gl.VERTEX_SHADER, source, url ? { url } : {});
			if (isErr(shader)) return shader;
			if (gpu.vertex) gl.deleteShader(gpu.vertex);
			gpu = { ...gpu, vertex: shader.value };
		}
		sources = { ...sources, vertex: { source, url } };
		return unit;
	};

	const ensureVertexShader = (): Result<WebGLShader, OffscreenWebGLError> => {
		if (gpu.vertex) return ok(gpu.vertex);
		if (!sources.vertex) return invalidState('Vertex shader is required');
		const result = applyVertexShader(sources.vertex.source, sources.vertex.url);
		return isErr(result) ? result : gpu.vertex ? ok(gpu.vertex) : invalidState('Vertex shader is unavailable');
	};

	const applyFragmentShaderGroups = (groups: string[][], urls?: string[][]): Outcome => {
		if (!sources.vertex) return invalidState('Vertex shader is required');
		if (!groups.length || groups.some((group) => !group.length)) return invalidInput('Shader groups cannot be empty');
		let compiled: Compiled | null = null;
		if (!isLost()) {
			const vertex = ensureVertexShader();
			if (isErr(vertex)) return vertex;
			const result = compileGroups(gl, vertex.value, groups, urls);
			if (isErr(result)) return result;
			compiled = result.value;
		}
		releasePrograms();
		gpu = { ...gpu, compiled };
		sources = { ...sources, fragment: { sources: groups, urls } };
		syncClaim();
		return unit;
	};

	const setupPingPongBuffers = (): Outcome => {
		const [width, height] = size;
		if (gpu.framebuffers) {
			for (const target of gpu.framebuffers) {
				const result = resizeFramebuffer(gl, target, width, height);
				if (isErr(result)) return result;
			}
			return unit;
		}
		const ping = createFramebuffer(gl, width, height);
		if (isErr(ping)) return ping;
		const pong = createFramebuffer(gl, width, height);
		if (isErr(pong)) return (destroyFramebuffer(gl, ping.value), pong);
		gpu = { ...gpu, framebuffers: [ping.value, pong.value] };
		return unit;
	};

	const setupWholeScreenQuad = (): Outcome => {
		if (!sources.fragment) return invalidState('No program available to setup quad');
		quadRequested = true;
		if (!gpu.compiled) return unit;
		for (const program of gpu.compiled.programs.flat()) {
			const buffer = createQuadBuffer(gl, program);
			if (isErr(buffer)) return buffer;
			gpu.quads.set(program, buffer.value);
		}
		return unit;
	};

	// ── Uniforms ──

	const updateUniform = (name: WebGLUniformName, value: UniformValue): Outcome => {
		uniforms.values = { ...uniforms.values, [name]: cloneUniform(value) };
		uniforms.versions.set(name, ++uniforms.version);
		return unit;
	};

	const updateUniforms = (values: UniformRecord): Outcome => {
		Object.entries(values).forEach(([name, value]) => updateUniform(name as WebGLUniformName, value));
		return unit;
	};

	const consumeUniformStream = () => {
		const values = readStream?.();
		if (!values) return;
		updateUniforms(values);
		streamNeedsPaint = true;
	};

	const lookup = <K, V>(map: Map<K, V>, key: K, create: () => V): V => {
		const existing = map.get(key);
		if (existing !== undefined) return existing;
		const value = create();
		map.set(key, value);
		return value;
	};

	/** Uploads only the uniforms whose version changed since this program last saw them. */
	const applyUniforms = (program: WebGLProgram) => {
		const applied = lookup(gpu.applied, program, () => new Map<WebGLUniformName, number>());
		const locations = lookup(gpu.locations, program, () => new Map<WebGLUniformName, WebGLUniformLocation | null>());
		for (const name in uniforms.values) {
			const uniform = name as WebGLUniformName;
			const version = uniforms.versions.get(uniform)!;
			if (applied.get(uniform) === version) continue;
			applied.set(uniform, version);
			const location = lookup(locations, uniform, () => gl.getUniformLocation(program, uniform));
			if (location) setFloatUniform(gl, location, uniforms.values[uniform]);
		}
	};

	// ── Rendering ──

	const bindQuad = (program: WebGLProgram) => {
		const buffer = gpu.quads.get(program);
		if (!buffer) return;
		const position = lookup(gpu.positions, program, () => gl.getAttribLocation(program, 'v_position'));
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
		gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 0, 0);
		gl.enableVertexAttribArray(position);
	};

	/**
	 * Every pass but the last renders into `pong` and then swaps, so the next pass samples the
	 * previous output from texture unit 0. The very last pass renders to the surface.
	 */
	const renderPasses = (compiled: Compiled) => {
		const [width, height] = size;
		const passes = compiled.programs.flat();
		let [ping, pong] = gpu.framebuffers ?? [];
		passes.forEach((program, index) => {
			gl.bindFramebuffer(gl.FRAMEBUFFER, index === passes.length - 1 ? null : (pong?.framebuffer ?? null));
			gl.viewport(0, 0, width, height);
			gl.clear(gl.COLOR_BUFFER_BIT);
			gl.useProgram(program);
			bindQuad(program);
			gl.activeTexture(gl.TEXTURE0);
			applyUniforms(program);
			gl.bindTexture(gl.TEXTURE_2D, ping?.texture ?? null);
			gl.drawArrays(gl.TRIANGLE_FAN, 0, 4);
			[ping, pong] = [pong, ping];
		});
	};

	const paintCanvas = (): Outcome => {
		if (clock.pausedAt !== null) return unit;
		consumeUniformStream();
		streamNeedsPaint = false;
		const compiled = gpu.compiled;
		if (isLost() || !compiled) return unit;
		const start = performance.now();
		if (surface.canvas.width < size[0] || surface.canvas.height < size[1]) surface.fit();
		withScissor(gl, size[0], size[1], () => renderPasses(compiled));
		options.onPaint?.(size[0], size[1]);
		const elapsed = performance.now() - start;
		stats.paints++;
		stats.paintMs += elapsed;
		stats.maxPaintMs = Math.max(stats.maxPaintMs, elapsed);
		return unit;
	};

	// ── Frame loop ──

	const runFrameCallback = (key: string, fn: RunOnWorkerContextFn) => {
		const report = (cause: unknown) => reportOnce(`callback:${key}`, new OffscreenWebGLError('callback', `${key} threw`, cause));
		try {
			const result = fn(manager, clock.frame, clock.timeElapsed);
			if (isPromiseLike(result)) result.then(undefined, report);
		} catch (cause) {
			report(cause);
		}
	};

	const onFrame = (now: number) => {
		clock.startTime ??= now;
		if (isLost()) return;
		clock.frame++;
		clock.timeElapsed = now - clock.startTime;
		consumeUniformStream();
		frameCallbacks.forEach((fn, key) => runFrameCallback(key, fn));
		if (!streamNeedsPaint) return;
		try {
			const result = paintCanvas();
			if (isErr(result)) reportOnce('paint', result.error);
		} catch (cause) {
			reportOnce('paint', OffscreenWebGLError.from(cause));
		}
	};

	const startFrameTask = () => {
		clock.task = scheduler.schedule(clock.frameInterval!, onFrame);
	};

	const stopFrameTask = () => {
		clock.task?.cancel();
		clock.task = null;
	};

	// ── Public API ──

	const manager: WebGLManager = {
		surface,

		setVertexShader: (source) => applyVertexShader(source),

		setFragmentShaders: (fragmentSources) => applyFragmentShaderGroups(fragmentSources.map((source) => [source])),

		setFragmentShaderGroups: (groups) => applyFragmentShaderGroups(groups),

		async setRemoteVertexShader(url) {
			const source = await fetchShaderSource(fetcher, url, 'vertex');
			return isErr(source) ? source : applyVertexShader(source.value, url);
		},

		setRemoteFragmentShaders: (urls) =>
			manager.setRemoteFragmentShaderGroups((typeof urls === 'string' ? [urls] : urls).map((url) => [url])),

		async setRemoteFragmentShaderGroups(urlGroups) {
			const multipass = isMultipass(urlGroups);
			const fetched = all(
				await Promise.all(
					urlGroups.map((urls, group) =>
						Promise.all(
							urls.map((url, pass) => fetchShaderSource(fetcher, url, 'fragment', multipass ? { group, pass } : {}))
						).then(all)
					)
				)
			);
			return isErr(fetched) ? fetched : applyFragmentShaderGroups(fetched.value, urlGroups);
		},

		setupWholeScreenQuad,
		updateUniform,
		updateUniforms,

		setUniformStream(stream) {
			readStream = stream ? createUniformStreamReader(stream) : null;
			streamNeedsPaint = false;
			return unit;
		},

		paintCanvas,

		resize(width, height) {
			size = [width, height];
			syncClaim();
			surface.fit();
			if (usesPingPong() && !isLost()) {
				const result = setupPingPongBuffers();
				if (isErr(result)) return result;
			}
			return paintCanvas();
		},

		setFrameRate(frameRate) {
			if (!(frameRate > 0)) return invalidInput('Frame rate must be greater than 0');
			clock.frameInterval = 1000 / frameRate;
			if (clock.task) clock.task.interval = clock.frameInterval;
			else if (clock.pausedAt === null && !destroyed) startFrameTask();
			return unit;
		},

		setPaused(paused) {
			if (paused === (clock.pausedAt !== null)) return unit;
			if (paused) {
				clock.pausedAt = performance.now();
				stopFrameTask();
				return unit;
			}
			if (clock.startTime !== null) clock.startTime += performance.now() - clock.pausedAt!;
			clock.pausedAt = null;
			if (clock.frameInterval !== null && !destroyed) startFrameTask();
			return paintCanvas();
		},

		restoreContext() {
			// Old handles died with the context; drop them without deleting.
			gpu = emptyGpu();
			const requested = quadRequested;
			if (sources.vertex) {
				const result = applyVertexShader(sources.vertex.source, sources.vertex.url);
				if (isErr(result)) return result;
			}
			if (sources.fragment) {
				const result = applyFragmentShaderGroups(sources.fragment.sources, sources.fragment.urls);
				if (isErr(result)) return result;
				if (requested) {
					const quad = setupWholeScreenQuad();
					if (isErr(quad)) return quad;
				}
			}
			if (usesPingPong()) {
				const result = setupPingPongBuffers();
				if (isErr(result)) return result;
			}
			reported.clear();
			return paintCanvas();
		},

		checkWebGLVitals() {
			if (destroyed) return invalidState('WebGL context not available');
			if (!gpu.compiled) return invalidState('No shader program linked');
			const code = gl.getError();
			return code === gl.NO_ERROR ? unit : invalidState(`WebGL error: ${code}`);
		},

		destroy() {
			if (destroyed) return unit;
			stopFrameTask();
			clock.frameInterval = null;
			readStream = null;
			streamNeedsPaint = false;
			frameCallbacks.clear();
			const lost = gl.isContextLost();
			destroyed = true;
			claim.release();
			if (lost) return unit;
			try {
				releasePrograms();
				if (gpu.vertex) gl.deleteShader(gpu.vertex);
				gpu.framebuffers?.forEach((target) => destroyFramebuffer(gl, target));
				gpu = emptyGpu();
				return unit;
			} catch (cause) {
				return err(new OffscreenWebGLError('cleanup', 'Failed to release WebGL resources', cause));
			}
		},

		takeStats() {
			const taken = { ...stats, paused: clock.pausedAt !== null, width: size[0], height: size[1] };
			Object.assign(stats, { paints: 0, paintMs: 0, maxPaintMs: 0 });
			return ok(taken);
		},

		getGLContext() {
			if (destroyed) throw new OffscreenWebGLError('invalid-state', 'WebGL context not available');
			return gl;
		},

		getProgram() {
			const programs = gpu.compiled?.programs;
			const program = programs?.[programs.length - 1]?.[programs[programs.length - 1].length - 1];
			if (!program) throw new OffscreenWebGLError('invalid-state', 'WebGL program not available');
			return program;
		},

		runOnContext(key, fn, onEachFrame = false) {
			if (!onEachFrame) return fn(manager, clock.frame, clock.timeElapsed);
			frameCallbacks.set(key, fn);
			reported.delete(`callback:${key}`);
			return undefined;
		},
	};

	Object.freeze(manager);

	return Object.freeze({
		...manager,

		hold(hold: boolean) {
			if (hold === !!held) return;
			if (hold) {
				held = { frame: clock.frame, timeElapsed: clock.timeElapsed, at: performance.now(), running: !!clock.task };
				return stopFrameTask();
			}
			const { frame, timeElapsed, at, running } = held!;
			held = null;
			clock.frame = frame;
			clock.timeElapsed = timeElapsed;
			if (clock.startTime !== null) clock.startTime += performance.now() - at;
			if (running && !destroyed && clock.frameInterval !== null) startFrameTask();
		},

		async renderFrame(frame: number, timeElapsed: number) {
			if (isLost()) return err(new OffscreenWebGLError('context-lost', 'The WebGL context was lost'));
			clock.frame = frame;
			clock.timeElapsed = timeElapsed;
			for (const [key, fn] of Array.from(frameCallbacks)) {
				try {
					await fn(manager, frame, timeElapsed);
				} catch (cause) {
					return err(new OffscreenWebGLError('callback', `${key} threw`, cause));
				}
			}
			return paintCanvas();
		},
	});
}
