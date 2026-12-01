/** The element's reactive inputs, their defaults, and the pure functions that interpret them. */
import { DEFAULT_FS_SHADER, DEFAULT_FS_SHADER_ES300 } from '../defaults';
import { OffscreenWebGLError, type ShaderStage } from '../errors';
import { DEFAULT_FRAME_RATE, type RunOnWorkerContextFn } from '../renderer/renderer';
import type { UniformStream } from '../uniform-stream';
import type { UniformRecord } from '../uniforms';
import { all, err, map, ok, tryCatch, type Result } from '../fx/result';
import { pipe } from '../fx/pipe';

export interface OffscreenWebGLConfig {
	vertexShader: string | undefined;
	vertexShaderURL: string | undefined;
	fragmentShader: string | string[][] | undefined;
	fragmentShaderURL: string | string[][] | undefined;
	/** Render with WebGL2, which also accepts GLSL ES 3.00 (`#version 300 es`) shaders. Changing it reconnects. */
	webgl2: boolean;
	/** Frames per second for `f_each*` callbacks and uniform stream paints. */
	refreshRate: number;
	disableResizeObserver: boolean;
	/** Pause rendering while offscreen, in a hidden tab, or skipped by `content-visibility`. */
	pauseWhenHidden: boolean;
	uniformStream: UniformStream | null;
	/** `u_*` uniforms. Merged over uniforms declared as `u_*` attributes. */
	uniforms: UniformRecord;
	/** `f_*` functions serialised to the worker. Keys containing `each` run on every frame. */
	functions: Record<string, RunOnWorkerContextFn>;
	/** Development only: show an overlay with frame rate, paint time, mode, size and status. */
	stats: boolean;
}

export const defaultConfig: Readonly<OffscreenWebGLConfig> = Object.freeze({
	vertexShader: undefined,
	vertexShaderURL: undefined,
	fragmentShader: undefined,
	fragmentShaderURL: undefined,
	webgl2: false,
	refreshRate: DEFAULT_FRAME_RATE,
	disableResizeObserver: false,
	pauseWhenHidden: true,
	uniformStream: null,
	uniforms: {},
	functions: {},
	stats: false,
});

/** What the worker needs to build the shader pipeline. A `null` vertex source means the default for each fragment. */
export type VertexPlan = { readonly kind: 'source'; readonly source: string | null } | { readonly kind: 'url'; readonly url: string };

export type FragmentPlan =
	| { readonly kind: 'groups'; readonly groups: string[][] }
	| { readonly kind: 'url'; readonly url: string }
	| { readonly kind: 'url-groups'; readonly groups: string[][] };

export interface ShaderPlans {
	readonly vertex: VertexPlan;
	readonly fragment: FragmentPlan;
}

const resolveURL = (url: string, stage: ShaderStage): Result<string, OffscreenWebGLError> =>
	tryCatch(
		() => new URL(url, globalThis.location?.origin).toString(),
		(cause) => new OffscreenWebGLError('fetch', `Invalid ${stage} shader URL ${url}`, cause)
	);

const resolveGroups = (groups: string[][]): Result<string[][], OffscreenWebGLError> =>
	all(groups.map((group) => all(group.map((url) => resolveURL(url, 'fragment')))));

/** Turns the shader-related config into a plan, resolving URLs against the page. Pure apart from `location`. */
export function planShaders(config: OffscreenWebGLConfig): Result<ShaderPlans, OffscreenWebGLError> {
	const vertex: Result<VertexPlan, OffscreenWebGLError> = config.vertexShaderURL
		? pipe(
				resolveURL(config.vertexShaderURL, 'vertex'),
				map((url): VertexPlan => ({ kind: 'url', url }))
			)
		: ok({ kind: 'source', source: config.vertexShader ?? null });
	if (vertex._tag === 'Err') return vertex;

	const { fragmentShaderURL, fragmentShader = config.webgl2 ? DEFAULT_FS_SHADER_ES300 : DEFAULT_FS_SHADER } = config;
	const fragment: Result<FragmentPlan, OffscreenWebGLError> = fragmentShaderURL
		? Array.isArray(fragmentShaderURL)
			? pipe(
					resolveGroups(fragmentShaderURL),
					map((groups): FragmentPlan => ({ kind: 'url-groups', groups }))
				)
			: pipe(
					resolveURL(fragmentShaderURL, 'fragment'),
					map((url): FragmentPlan => ({ kind: 'url', url }))
				)
		: Array.isArray(fragmentShader)
			? ok({ kind: 'groups', groups: fragmentShader })
			: ok({ kind: 'groups', groups: [[fragmentShader]] });
	if (fragment._tag === 'Err') return fragment;

	return ok({ vertex: vertex.value, fragment: fragment.value });
}

/** A stable identity for the shader inputs, used to detect when the pipeline must be rebuilt. */
export const shaderKey = (config: OffscreenWebGLConfig): string =>
	JSON.stringify([config.vertexShader, config.vertexShaderURL, config.fragmentShader, config.fragmentShaderURL]);

export const functionSources = (functions: Record<string, RunOnWorkerContextFn>): Record<string, string> =>
	Object.fromEntries(Object.entries(functions).map(([key, fn]) => [key, fn.toString()]));

export const runsEachFrame = (key: string): boolean => key.includes('each');

export const validateRefreshRate = (value: number): Result<number, OffscreenWebGLError> =>
	value > 0 && Number.isFinite(value)
		? ok(value)
		: err(new OffscreenWebGLError('invalid-input', `refreshRate must be a positive number, received ${value}`));

/** Device-pixel size of a CSS box, or `null` if it has no area yet. */
export const pixelSize = (width: number, height: number, ratio: number): [number, number] | null =>
	width > 0 && height > 0 ? [Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio))] : null;
