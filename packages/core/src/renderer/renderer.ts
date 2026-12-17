/**
 * The renderer owns the GPU resources for one `<offscreen-webgl>` and draws them into a shared
 * surface. Operations that can fail return a `Result`.
 */
import { createTextures, type TextureFrame } from './textures';
import { defaultVertexShaderFor } from '../defaults';
import { OffscreenWebGLError, shaderLabel, type ShaderDetails, type ShaderStage } from '../errors';
import { createFrameScheduler, type FrameScheduler, type FrameTask } from '../frame-scheduler';
import { createUniformStreamReader, type SharedUniformStream } from '../uniform-stream';
import {
	cloneUniform,
	isManagedUniform,
	type NoManagedUniforms,
	type UniformRecord,
	type UniformValue,
	type WebGLUniformName,
} from '../uniforms';
import { all, err, isErr, ok, unit, type Result } from '../fx/result';
import type { Surface, SurfaceClaim } from './surface';
import {
	compileShader,
	createFramebuffer,
	createQuadBuffer,
	destroyFramebuffer,
	linkProgram,
	resizeFramebuffer,
	activeUniforms,
	setUniform,
	withScissor,
	type Framebuffer,
	type GL,
	type UniformSlot,
} from './webgl';

export type { WebGLUniformName } from '../uniforms';
type Outcome = Result<void, OffscreenWebGLError>;

/** Renderer operations exposed through the session protocol. */
export interface WebGLManager {
	readonly surface: Surface;
	/** `null` uses the default vertex shader matching each fragment shader's GLSL version. */
	setVertexShader(source: string | null): Outcome;
	setFragmentShaders(sources: string[]): Outcome;
	setFragmentShaderGroups(groups: string[][]): Outcome;
	setRemoteVertexShader(url: string): Promise<Outcome>;
	setRemoteFragmentShaders(urls: string | string[]): Promise<Outcome>;
	setRemoteFragmentShaderGroups(urlGroups: string[][]): Promise<Outcome>;
	setupWholeScreenQuad(): Outcome;
	updateUniform(uniform: WebGLUniformName, value: UniformValue): Outcome;
	updateUniforms(values: UniformRecord & NoManagedUniforms): Outcome;
	/** Takes ownership of the frame. Pass null to remove the binding. */
	setTexture(name: string, frame: TextureFrame | null): Outcome;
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
	'setTexture',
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
	/** Receives asynchronous failures from scheduled paints. */
	onError?: (error: OffscreenWebGLError) => void;
	scheduler?: FrameScheduler;
	fetch?: (url: string) => Promise<Response>;
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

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

interface Program {
	readonly handle: WebGLProgram;
	readonly slots: Map<string, UniformSlot>;
	readonly resolution?: UniformSlot;
	readonly time?: UniformSlot;
	readonly frame?: UniformSlot;
	appliedSize?: readonly [number, number];
}

interface Compiled {
	readonly shaders: WebGLShader[][];
	readonly programs: Program[];
	readonly animated: boolean;
}

function findSlot(slots: Map<string, UniformSlot>, name: string, ...types: number[]): UniformSlot | undefined {
	const slot = slots.get(name);
	return slot && !slot.isArray && types.includes(slot.type) ? slot : undefined;
}

type VertexFor = (fragment: string) => Result<WebGLShader, OffscreenWebGLError>;

function compileGroups(gl: GL, vertexFor: VertexFor, sources: string[][], urls?: string[][]): Result<Compiled, OffscreenWebGLError> {
	const multipass = isMultipass(sources);
	const shaders: WebGLShader[][] = [];
	const programs: Program[] = [];
	const release = () => {
		shaders.forEach((group) => group.forEach((shader) => gl.deleteShader(shader)));
		programs.forEach(({ handle }) => gl.deleteProgram(handle));
	};
	for (let group = 0; group < sources.length; group++) {
		shaders.push([]);
		for (let pass = 0; pass < sources[group].length; pass++) {
			const details = detailsFor(multipass, group, pass, urls?.[group]?.[pass]);
			const shader = compileShader(gl, gl.FRAGMENT_SHADER, sources[group][pass], details);
			if (isErr(shader)) return (release(), shader);
			shaders[group].push(shader.value);
			const vertex = vertexFor(sources[group][pass]);
			if (isErr(vertex)) return (release(), vertex);
			const program = linkProgram(gl, vertex.value, shader.value, details);
			if (isErr(program)) return (release(), program);
			const handle = program.value;
			const slots = activeUniforms(gl, handle);
			programs.push({
				handle,
				slots,
				resolution: findSlot(slots, 'u_resolution', gl.FLOAT_VEC2),
				time: findSlot(slots, 'u_time', gl.FLOAT),
				frame: findSlot(slots, 'u_frame', gl.FLOAT, gl.INT, gl.UNSIGNED_INT),
			});
		}
	}
	return ok({ shaders, programs, animated: programs.some(({ time, frame }) => !!time || !!frame) });
}

// ── State ────────────────────────────────────────────────────────────────────

interface Sources {
	/** A `null` source stands for the default vertex shader of each fragment's GLSL version. */
	vertex: { source: string | null; url?: string } | null;
	fragment: { sources: string[][]; urls?: string[][] } | null;
}

/** GPU handles. All of them become invalid together when the context is lost. */
interface Gpu {
	/** Compiled vertex shaders by source: the user's, or the defaults the fragments needed. */
	vertices: Map<string, WebGLShader>;
	compiled: Compiled | null;
	quads: Map<WebGLProgram, WebGLBuffer>;
	framebuffers: readonly [Framebuffer, Framebuffer] | null;
	positions: Map<WebGLProgram, number>;
	applied: Map<WebGLProgram, Map<WebGLUniformName, number>>;
}

const emptyGpu = (): Gpu => ({
	vertices: new Map(),
	compiled: null,
	quads: new Map(),
	framebuffers: null,
	positions: new Map(),
	applied: new Map(),
});

export function createRenderer(surface: Surface, options: RendererOptions = {}): WebGLManager {
	const scheduler = options.scheduler ?? createFrameScheduler();
	const fetcher = options.fetch ?? ((url: string) => fetch(url));
	const gl = surface.gl;
	const textures = createTextures(gl);

	let destroyed = false;
	let size: [number, number] = [options.width ?? surface.canvas.width, options.height ?? surface.canvas.height];
	let sources: Sources = { vertex: null, fragment: null };
	let gpu = emptyGpu();
	let quadRequested = false;
	const uniforms = { values: {} as UniformRecord, versions: new Map<WebGLUniformName, number>(), version: 0 };
	const stats = { paints: 0, paintMs: 0, maxPaintMs: 0 };
	let pausedAt: number | null = null;
	let startedAt: number | null = null;
	let frame = 0;
	let frameInterval = 1000 / DEFAULT_FRAME_RATE;
	let frameTask: FrameTask | null = null;
	let reportedPaintError: string | null = null;
	let readStream: (() => UniformRecord | null) | null = null;
	const claim: SurfaceClaim = surface.claim({ width: size[0], height: size[1], active: false });

	const isLost = () => destroyed || gl.isContextLost();
	const usesPingPong = () => !!sources.fragment && isMultipass(sources.fragment.sources);
	const syncClaim = () => claim.update({ width: size[0], height: size[1], active: !!gpu.compiled });

	const reportPaintError = (error: OffscreenWebGLError) => {
		const signature = `${error.message}:${error.cause instanceof Error ? error.cause.message : String(error.cause)}`;
		if (reportedPaintError === signature) return;
		reportedPaintError = signature;
		options.onError?.(error);
	};

	// ── GPU resource management ──

	const releasePrograms = () => {
		gpu.compiled?.shaders.forEach((group) => group.forEach((shader) => gl.deleteShader(shader)));
		gpu.compiled?.programs.forEach(({ handle }) => gl.deleteProgram(handle));
		gpu.quads.forEach((buffer) => gl.deleteBuffer(buffer));
		gpu = { ...gpu, compiled: null, quads: new Map(), positions: new Map(), applied: new Map() };
		quadRequested = false;
	};

	const releaseVertices = () => gpu.vertices.forEach((shader) => gl.deleteShader(shader));

	const applyVertexShader = (source: string | null, url?: string): Outcome => {
		if (!isLost()) {
			// A user shader is compiled right away so its errors surface here; defaults compile on demand.
			const shader = source === null ? null : compileShader(gl, gl.VERTEX_SHADER, source, url ? { url } : {});
			if (shader && isErr(shader)) return shader;
			releaseVertices();
			gpu = { ...gpu, vertices: new Map(shader ? [[source!, shader.value]] : []) };
		}
		sources = { ...sources, vertex: { source, url } };
		return unit;
	};

	const vertexFor: VertexFor = (fragment) => {
		if (!sources.vertex) return invalidState('Vertex shader is required');
		const { url } = sources.vertex;
		const source = sources.vertex.source ?? defaultVertexShaderFor(fragment);
		const cached = gpu.vertices.get(source);
		if (cached) return ok(cached);
		const shader = compileShader(gl, gl.VERTEX_SHADER, source, url ? { url } : {});
		if (!isErr(shader)) gpu.vertices.set(source, shader.value);
		return shader;
	};

	const applyFragmentShaderGroups = (groups: string[][], urls?: string[][]): Outcome => {
		if (!sources.vertex) return invalidState('Vertex shader is required');
		if (!groups.length || groups.some((group) => !group.length)) return invalidInput('Shader groups cannot be empty');
		let compiled: Compiled | null = null;
		if (!isLost()) {
			const result = compileGroups(gl, vertexFor, groups, urls);
			if (isErr(result)) return result;
			compiled = result.value;
		}
		releasePrograms();
		gpu = { ...gpu, compiled };
		sources = { ...sources, fragment: { sources: groups, urls } };
		syncClaim();
		syncFrameTask();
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
		for (const { handle } of gpu.compiled?.programs ?? []) {
			const buffer = createQuadBuffer(gl, handle);
			if (isErr(buffer)) return buffer;
			gpu.quads.set(handle, buffer.value);
		}
		quadRequested = true;
		syncFrameTask();
		return unit;
	};

	// ── Uniforms ──

	const managedUniformError = (name: string) => invalidInput(`${name} is supplied by the renderer`);

	const storeUniform = (name: WebGLUniformName, value: UniformValue) => {
		uniforms.values = { ...uniforms.values, [name]: cloneUniform(value) };
		uniforms.versions.set(name, ++uniforms.version);
	};

	const updateUniform = (name: WebGLUniformName, value: UniformValue): Outcome => {
		if (isManagedUniform(name)) return managedUniformError(name);
		storeUniform(name, value);
		return unit;
	};

	const updateUniforms = (values: UniformRecord): Outcome => {
		const entries = Object.entries(values);
		const managed = entries.find(([name]) => isManagedUniform(name));
		if (managed) return managedUniformError(managed[0]);
		entries.forEach(([name, value]) => storeUniform(name as WebGLUniformName, value));
		return unit;
	};

	const consumeUniformStream = () => {
		const values = readStream?.();
		if (!values) return false;
		updateUniforms(values);
		return true;
	};

	const lookup = <K, V>(map: Map<K, V>, key: K, create: () => V): V => {
		const existing = map.get(key);
		if (existing !== undefined) return existing;
		const value = create();
		map.set(key, value);
		return value;
	};

	/** Uploads only the uniforms whose version changed since this program last saw them. */
	const applyUniforms = (program: Program, time: number) => {
		const { handle, slots } = program;
		const applied = lookup(gpu.applied, handle, () => new Map<WebGLUniformName, number>());
		for (const name in uniforms.values) {
			const uniform = name as WebGLUniformName;
			const version = uniforms.versions.get(uniform)!;
			if (applied.get(uniform) === version) continue;
			applied.set(uniform, version);
			const slot = slots.get(uniform);
			if (slot) setUniform(gl, slot, uniforms.values[uniform]);
		}
		if (program.resolution && program.appliedSize !== size) {
			setUniform(gl, program.resolution, size);
			program.appliedSize = size;
		}
		if (program.time) setUniform(gl, program.time, time);
		if (program.frame) setUniform(gl, program.frame, frame);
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
	const renderPasses = (compiled: Compiled, time: number) => {
		const [width, height] = size;
		const passes = compiled.programs;
		let [ping, pong] = gpu.framebuffers ?? [];
		passes.forEach((program, index) => {
			gl.bindFramebuffer(gl.FRAMEBUFFER, index === passes.length - 1 ? null : (pong?.framebuffer ?? null));
			gl.viewport(0, 0, width, height);
			gl.clear(gl.COLOR_BUFFER_BIT);
			gl.useProgram(program.handle);
			bindQuad(program.handle);
			applyUniforms(program, time);
			textures.bind(program.slots);
			gl.bindTexture(gl.TEXTURE_2D, ping?.texture ?? null);
			gl.drawArrays(gl.TRIANGLE_FAN, 0, 4);
			[ping, pong] = [pong, ping];
		});
	};

	const paintCanvas = (): Outcome => {
		if (pausedAt !== null) return unit;
		consumeUniformStream();
		const compiled = gpu.compiled;
		if (isLost() || !compiled) return unit;
		if (usesPingPong() && !gpu.framebuffers) {
			const result = setupPingPongBuffers();
			if (isErr(result)) return result;
		}
		const start = performance.now();
		const time = (start - (startedAt ?? start)) / 1000;
		if (surface.canvas.width < size[0] || surface.canvas.height < size[1]) surface.fit();
		withScissor(gl, size[0], size[1], () => renderPasses(compiled, time));
		options.onPaint?.(size[0], size[1]);
		startedAt ??= start;
		frame++;
		const elapsed = performance.now() - start;
		stats.paints++;
		stats.paintMs += elapsed;
		stats.maxPaintMs = Math.max(stats.maxPaintMs, elapsed);
		return unit;
	};

	// ── Scheduled rendering ──

	const onFrame = () => {
		if (isLost()) return;
		try {
			if (!consumeUniformStream() && !gpu.compiled?.animated) return;
			const result = paintCanvas();
			if (isErr(result)) reportPaintError(result.error);
		} catch (cause) {
			reportPaintError(OffscreenWebGLError.from(cause));
		}
	};

	const syncFrameTask = () => {
		if (destroyed || pausedAt !== null || !quadRequested || !gpu.compiled || (!readStream && !gpu.compiled.animated)) {
			frameTask?.cancel();
			frameTask = null;
		} else if (frameTask) frameTask.interval = frameInterval;
		else frameTask = scheduler.schedule(frameInterval, onFrame);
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

		setTexture(name, source) {
			try {
				if (isLost()) return unit;
				textures.upload(name, source);
				if (!source)
					gpu.compiled?.programs.forEach(({ slots, handle }) => {
						const slot = findSlot(slots, name, gl.SAMPLER_2D);
						if (slot) {
							gl.useProgram(handle);
							gl.uniform1i(slot.location, 0);
							gpu.applied.get(handle)?.delete(name as WebGLUniformName);
						}
					});
				return gpu.compiled?.animated ? unit : paintCanvas();
			} catch (cause) {
				return err(OffscreenWebGLError.from(cause));
			} finally {
				source?.close();
			}
		},

		setUniformStream(stream) {
			const managed = stream?.uniforms.find(([name]) => isManagedUniform(name));
			if (managed) return managedUniformError(managed[0]);
			readStream = stream ? createUniformStreamReader(stream) : null;
			syncFrameTask();
			return unit;
		},

		paintCanvas,

		resize(width, height) {
			if (size[0] !== width || size[1] !== height) size = [width, height];
			syncClaim();
			surface.fit();
			if (usesPingPong() && !isLost()) {
				const result = setupPingPongBuffers();
				if (isErr(result)) return result;
			}
			return paintCanvas();
		},

		setFrameRate(frameRate) {
			if (!(frameRate > 0 && Number.isFinite(frameRate))) return invalidInput('Frame rate must be greater than 0');
			frameInterval = 1000 / frameRate;
			syncFrameTask();
			return unit;
		},

		setPaused(next) {
			if (next === (pausedAt !== null)) return unit;
			const now = performance.now();
			if (next) pausedAt = now;
			else {
				if (startedAt !== null) startedAt += now - pausedAt!;
				pausedAt = null;
			}
			syncFrameTask();
			return next ? unit : paintCanvas();
		},

		restoreContext() {
			// Old handles died with the context; drop them without deleting.
			textures.clear(true);
			gpu = emptyGpu();
			syncFrameTask();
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
			reportedPaintError = null;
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
			destroyed = true;
			readStream = null;
			syncFrameTask();
			const lost = gl.isContextLost();
			textures.clear(lost);
			claim.release();
			if (lost) return unit;
			try {
				releasePrograms();
				releaseVertices();
				gpu.framebuffers?.forEach((target) => destroyFramebuffer(gl, target));
				gpu = emptyGpu();
				return unit;
			} catch (cause) {
				return err(new OffscreenWebGLError('cleanup', 'Failed to release WebGL resources', cause));
			}
		},

		takeStats() {
			const taken = { ...stats, paused: pausedAt !== null, width: size[0], height: size[1] };
			Object.assign(stats, { paints: 0, paintMs: 0, maxPaintMs: 0 });
			return ok(taken);
		},
	};

	return Object.freeze(manager);
}
