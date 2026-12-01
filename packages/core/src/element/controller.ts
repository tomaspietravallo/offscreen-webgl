/**
 * The controller is the framework-agnostic brain behind `<offscreen-webgl>`. It turns a stream of
 * config updates and connect/disconnect calls into worker commands, and reports state changes.
 *
 * Every resource lives in a `Scope`: one per connection, plus a restartable child scope per
 * side effect (resize observer, visibility tracking, uniform stream). Disconnecting closes the
 * connection scope, which tears everything down in reverse order.
 */
import type { RecordOptions, SnapshotOptions } from '../capture/options';
import { isDataCloneError, OffscreenWebGLError } from '../errors';
import type { Runtime, Session } from '../runtime';
import type { FrameTask } from '../frame-scheduler';
import { diffUniforms, isEmpty, type UniformRecord } from '../uniforms';
import { err, isErr, map, ok, type Result } from '../fx/result';
import { acquireRelease, createScope, createSerialScope, delay, listen, type Scope, type SerialScope } from '../fx/scope';
import { startStatsOverlay } from './stats-overlay';
import {
	defaultConfig,
	functionSources,
	pixelSize,
	planShaders,
	runsEachFrame,
	shaderKey,
	validateRefreshRate,
	type FragmentPlan,
	type OffscreenWebGLConfig,
	type ShaderPlans,
	type VertexPlan,
} from './config';

declare const process: { env: Record<string, string | undefined> };

const STREAM_ATTACH_TIMEOUT_MS = 1000;
const SHADER_KEYS: readonly (keyof OffscreenWebGLConfig)[] = ['vertexShader', 'vertexShaderURL', 'fragmentShader', 'fragmentShaderURL'];
const VISIBILITY_MARGIN = '100px';

export interface ViewState {
	readonly loading: boolean;
	readonly ready: boolean;
	readonly error: OffscreenWebGLError | null;
}

export const initialViewState: ViewState = Object.freeze({ loading: false, ready: false, error: null });

export interface ControllerOptions {
	runtime: () => Runtime;
	onState: (state: ViewState) => void;
	onReady: () => void;
	onError: (error: OffscreenWebGLError) => void;
}

export interface Controller {
	readonly state: ViewState;
	readonly config: Readonly<OffscreenWebGLConfig>;
	update(patch: Partial<OffscreenWebGLConfig>): void;
	/** Uniforms read from `u_*` attributes. `config.uniforms` takes precedence over them. */
	setAttributeUniforms(uniforms: UniformRecord): void;
	connect(canvas: HTMLCanvasElement): void;
	disconnect(): void;
	snapshot(options?: SnapshotOptions): Promise<Result<Blob, OffscreenWebGLError>>;
	/** Recordings in progress are aborted when the element disconnects. */
	record(options: RecordOptions): Promise<Result<Blob, OffscreenWebGLError>>;
}

/** What has been sent to the worker, so updates can be diffed instead of resent. */
interface Sent {
	shaders: string;
	uniforms: UniformRecord;
	functions: Record<string, string>;
	refreshRate: number;
}

/** Restartable side effects and the config fields they depend on. */
interface Effects {
	stream: SerialScope;
	resize: SerialScope;
	visibility: SerialScope;
	stats: SerialScope;
}

interface Connection {
	readonly canvas: HTMLCanvasElement;
	readonly scope: Scope;
	readonly session: Session;
	readonly effects: Effects;
	size: [number, number];
	sent: Sent | null;
	/** Incremented on every shader rebuild so stale completions are ignored. */
	generation: number;
	/** Config values the running effects were started with. */
	running: Pick<OffscreenWebGLConfig, 'uniformStream' | 'disableResizeObserver' | 'pauseWhenHidden' | 'stats'> | null;
}

const vertexStep = (session: Session, plan: VertexPlan) =>
	plan.kind === 'url' ? session.setRemoteVertexShader(plan.url) : session.setVertexShader(plan.source);

const fragmentStep = (session: Session, plan: FragmentPlan) => {
	switch (plan.kind) {
		case 'url':
			return session.setRemoteFragmentShaders(plan.url);
		case 'url-groups':
			return session.setRemoteFragmentShaderGroups(plan.groups);
		case 'groups':
			return session.setFragmentShaderGroups(plan.groups);
	}
};

const shaderSteps = (session: Session, plans: ShaderPlans): Promise<Result<void, OffscreenWebGLError>>[] => [
	vertexStep(session, plans.vertex),
	fragmentStep(session, plans.fragment),
	session.setupWholeScreenQuad(),
];

/** Resolves to the first failure among `steps`, or `null` if all succeeded. */
const firstFailure = async (steps: Promise<Result<void, OffscreenWebGLError>>[]): Promise<OffscreenWebGLError | null> => {
	const results = await Promise.all(steps);
	return results.find(isErr)?.error ?? null;
};

export function createController(options: ControllerOptions): Controller {
	let config: OffscreenWebGLConfig = { ...defaultConfig };
	let attributeUniforms: UniformRecord = {};
	let state: ViewState = initialViewState;
	let connection: Connection | null = null;
	let flushQueued = false;
	/** Set when a shader input changed identity, so flush only serialises shaders when needed. */
	let shadersDirty = false;

	const effectiveUniforms = (): UniformRecord => ({ ...attributeUniforms, ...config.uniforms });

	const setState = (patch: Partial<ViewState>) => {
		const next = { ...state, ...patch };
		if (next.loading === state.loading && next.ready === state.ready && next.error === state.error) return;
		state = next;
		options.onState(state);
	};

	const report = (cause: unknown, fatal: boolean) => {
		const error = OffscreenWebGLError.from(cause);
		setState({ error, loading: false, ready: fatal ? false : state.ready });
		options.onError(error);
	};

	/** For calls nobody awaits: failures are reported as non-fatal errors unless the scope already closed. */
	const fire = (scope: Scope, call: Promise<Result<unknown, OffscreenWebGLError>>) =>
		void call.then((result) => {
			if (isErr(result) && !scope.closed) report(result.error, false);
		});

	const becomeReady = () => {
		const wasReady = state.ready;
		setState({ loading: false, ready: true, error: null });
		if (!wasReady) options.onReady();
	};

	// ── Side effects ──

	const startStream = (conn: Connection, scope: Scope) => {
		const stream = config.uniformStream;
		if (!stream) return;
		const { session } = conn;
		let latest: UniformRecord = {};
		let task: FrameTask | null = null;
		let subscribed = false;
		scope.add(() => task?.cancel());

		const useMessages = () => {
			if (scope.closed || subscribed) return;
			subscribed = true;
			const unsubscribe = stream.subscribe((values) => {
				latest = values;
				task ??= options.runtime().scheduler.schedule(1000 / config.refreshRate, () => {
					task?.cancel();
					task = null;
					if (scope.closed) return;
					fire(scope, session.updateUniforms(latest));
					fire(scope, session.paintCanvas());
				});
			});
			scope.add(unsubscribe);
		};

		if (!stream.sharedMemory) return useMessages();

		scope.add(() => void session.setUniformStream(null));
		const attach = scope.fork();
		delay(attach, STREAM_ATTACH_TIMEOUT_MS, () => {
			if (scope.closed) return;
			fire(scope, session.setUniformStream(null));
			useMessages();
		});
		void session.setUniformStream(stream.sharedMemory).then((result) => {
			attach.close();
			if (scope.closed || !isErr(result)) return;
			if (isDataCloneError(result.error)) useMessages();
			else report(result.error, true);
		});
	};

	const startResize = (conn: Connection, scope: Scope) => {
		if (config.disableResizeObserver || typeof ResizeObserver === 'undefined') return;
		const observer = acquireRelease(
			scope,
			() =>
				new ResizeObserver((entries) => {
					const { width, height } = entries[0].contentRect;
					const size = pixelSize(width, height, globalThis.devicePixelRatio || 1);
					if (!size || (conn.size[0] === size[0] && conn.size[1] === size[1])) return;
					conn.size = size;
					fire(scope, conn.session.updateUniform('u_resolution', size));
					void conn.session.resize(size[0], size[1]).then((result) => {
						if (isErr(result) && !scope.closed) report(result.error, true);
					});
				}),
			(observer) => observer.disconnect()
		);
		observer.observe(conn.canvas);
	};

	const startVisibility = (conn: Connection, scope: Scope) => {
		if (!config.pauseWhenHidden || typeof IntersectionObserver === 'undefined') return;
		const { canvas, session } = conn;
		const reasons = { offscreen: false, hidden: false, skipped: false };
		let paused = false;
		const update = (patch: Partial<typeof reasons>) => {
			Object.assign(reasons, patch);
			const shouldPause = reasons.offscreen || reasons.hidden || reasons.skipped;
			if (paused === shouldPause) return;
			paused = shouldPause;
			fire(scope, session.setPaused(paused));
		};
		scope.add(() => {
			if (paused) void session.setPaused(false);
		});

		const observer = acquireRelease(
			scope,
			() =>
				new IntersectionObserver((entries) => update({ offscreen: !entries[entries.length - 1].isIntersecting }), {
					rootMargin: VISIBILITY_MARGIN,
					scrollMargin: VISIBILITY_MARGIN,
				} as IntersectionObserverInit),
			(observer) => observer.disconnect()
		);
		observer.observe(canvas);

		const onVisibilityChange = () => update({ hidden: document.visibilityState === 'hidden' });
		onVisibilityChange();
		listen(scope, document, 'visibilitychange', onVisibilityChange);
		listen(
			scope,
			document,
			'contentvisibilityautostatechange',
			(event) => {
				if ((event.target as Node).contains(canvas)) update({ skipped: (event as ContentVisibilityAutoStateChangeEvent).skipped });
			},
			true
		);
	};

	const startStats = (conn: Connection, scope: Scope) => {
		if (!config.stats) return;
		const show = () => {
			if (process.env.NODE_ENV !== 'production') {
				startStatsOverlay(scope, {
					canvas: conn.canvas,
					session: conn.session,
					mode: () => options.runtime().mode,
					state: () => state,
				});
			}
		};
		try {
			show();
		} catch {
			// Without a bundler defining `process.env.NODE_ENV` the overlay stays off.
		}
	};

	/** (Re)starts the effects whose inputs changed since they were last started. */
	const syncEffects = (conn: Connection) => {
		const previous = conn.running;
		if (!previous || previous.uniformStream !== config.uniformStream) startStream(conn, conn.effects.stream.replace());
		if (!previous || previous.disableResizeObserver !== config.disableResizeObserver) startResize(conn, conn.effects.resize.replace());
		if (!previous || previous.pauseWhenHidden !== config.pauseWhenHidden) startVisibility(conn, conn.effects.visibility.replace());
		if (!previous || previous.stats !== config.stats) startStats(conn, conn.effects.stats.replace());
		conn.running = {
			uniformStream: config.uniformStream,
			disableResizeObserver: config.disableResizeObserver,
			pauseWhenHidden: config.pauseWhenHidden,
			stats: config.stats,
		};
	};

	// ── Pushing config to the worker ──

	const rebuildShaders = async (conn: Connection, sent: Sent) => {
		const plans = planShaders(config);
		sent.shaders = shaderKey(config);
		const generation = ++conn.generation;
		if (isErr(plans)) return report(plans.error, true);
		const failure = await firstFailure([...shaderSteps(conn.session, plans.value), conn.session.resize(conn.size[0], conn.size[1])]);
		if (conn.scope.closed || generation !== conn.generation) return;
		if (failure) report(failure, true);
		else becomeReady();
	};

	const flush = () => {
		flushQueued = false;
		const conn = connection;
		const sent = conn?.sent;
		if (!conn || !sent || conn.scope.closed) return;
		const { session } = conn;

		if (shadersDirty) {
			shadersDirty = false;
			if (sent.shaders !== shaderKey(config)) void rebuildShaders(conn, sent);
		}

		const changed = diffUniforms(sent.uniforms, effectiveUniforms());
		if (!isEmpty(changed)) {
			sent.uniforms = { ...sent.uniforms, ...changed };
			fire(conn.scope, session.updateUniforms(changed));
			fire(conn.scope, session.paintCanvas());
		}

		Object.entries(config.functions).forEach(([key, fn]) => {
			const source = fn.toString();
			if (sent.functions[key] === source) return;
			sent.functions = { ...sent.functions, [key]: source };
			fire(conn.scope, session.runOnContext(key, fn, runsEachFrame(key)));
		});

		if (!Object.is(sent.refreshRate, config.refreshRate)) {
			const rate = validateRefreshRate(config.refreshRate);
			if (isErr(rate)) report(rate.error, false);
			else fire(conn.scope, session.setFrameRate(rate.value));
			sent.refreshRate = config.refreshRate;
		}

		syncEffects(conn);
	};

	const scheduleFlush = () => {
		if (flushQueued || !connection?.sent) return;
		flushQueued = true;
		queueMicrotask(flush);
	};

	// ── Connection lifecycle ──

	const initialSize = (canvas: HTMLCanvasElement): [number, number] => {
		if (config.disableResizeObserver) return [canvas.width, canvas.height];
		const rect = canvas.getBoundingClientRect();
		return pixelSize(rect.width, rect.height, globalThis.devicePixelRatio || 1) ?? [canvas.width, canvas.height];
	};

	const initialize = async (conn: Connection) => {
		const { session, size } = conn;
		const sentShaders = shaderKey(config);
		const uniforms = effectiveUniforms();
		const functions = config.functions;
		const plans = planShaders(config);
		// An invalid refresh rate is not fatal: report it and keep the default.
		const rate = validateRefreshRate(config.refreshRate);
		if (isErr(rate)) report(rate.error, false);
		const refreshRate = isErr(rate) ? defaultConfig.refreshRate : rate.value;

		const failure = isErr(plans)
			? plans.error
			: await firstFailure([
					...shaderSteps(session, plans.value),
					session.updateUniforms(uniforms),
					...Object.entries(functions).map(([key, fn]) =>
						session.runOnContext(key, fn, runsEachFrame(key)).then(map((): void => undefined))
					),
					session.setFrameRate(refreshRate),
					session.updateUniform('u_resolution', size),
					session.resize(size[0], size[1]),
				]);
		if (conn.scope.closed) return;
		// Record what was sent even on failure, so a later fix (e.g. a corrected shader) is diffed and applied.
		conn.sent = isErr(plans)
			? { shaders: sentShaders, uniforms: {}, functions: {}, refreshRate: -1 }
			: { shaders: sentShaders, uniforms: { ...uniforms }, functions: functionSources(functions), refreshRate: config.refreshRate };
		if (failure) report(failure, true);
		else becomeReady();
		// Pick up anything that changed while loading, and start the side effects.
		flush();
	};

	const connect = (canvas: HTMLCanvasElement) => {
		if (connection?.canvas === canvas) return;
		disconnect();
		setState({ loading: true, ready: false, error: null });

		const session = options.runtime().connect(canvas);
		if (isErr(session)) return report(session.error, true);

		const scope = createScope();
		scope.add(() => void session.value.destroy());
		const conn: Connection = {
			canvas,
			scope,
			session: session.value,
			effects: {
				stream: createSerialScope(scope),
				resize: createSerialScope(scope),
				visibility: createSerialScope(scope),
				stats: createSerialScope(scope),
			},
			size: initialSize(canvas),
			sent: null,
			generation: 0,
			running: null,
		};
		connection = conn;

		scope.add(
			session.value.subscribe((event) => {
				if (scope.closed) return;
				if (event.type === 'error') return report(event.error, false);
				if (state.error?.kind === 'context-lost') setState({ error: null });
				if (state.ready) options.onReady();
			})
		);

		void initialize(conn);
	};

	const disconnect = () => {
		const conn = connection;
		if (!conn) return;
		connection = null;
		const errors = conn.scope.close();
		if (errors.length)
			report(new OffscreenWebGLError('cleanup', 'Failed to release resources', errors.length === 1 ? errors[0] : errors), false);
		setState({ loading: false, ready: false });
	};

	// ── Capture ──

	const readyConnection = (): Result<Connection, OffscreenWebGLError> =>
		connection && state.ready
			? ok(connection)
			: err(new OffscreenWebGLError('invalid-state', 'Nothing is rendering yet; wait for the ready event'));

	const snapshot = (options?: SnapshotOptions) => {
		const conn = readyConnection();
		return isErr(conn) ? Promise.resolve(conn) : conn.value.session.snapshot(options);
	};

	const record = async (options: RecordOptions) => {
		const conn = readyConnection();
		if (isErr(conn)) return conn;
		const scope = conn.value.scope.fork();
		const abort = new AbortController();
		scope.add(() => abort.abort());
		if (options?.signal) listen(scope, options.signal, 'abort', () => abort.abort());
		if (options?.signal?.aborted) abort.abort();
		const result = await conn.value.session.record({ ...options, signal: abort.signal });
		scope.close();
		return result;
	};

	return {
		get state() {
			return state;
		},
		get config() {
			return config;
		},
		update(patch) {
			// `undefined` restores a key's default. Unchanged values are ignored entirely.
			let next: OffscreenWebGLConfig | null = null;
			for (const key in patch) {
				const name = key as keyof OffscreenWebGLConfig;
				const value = patch[name] ?? defaultConfig[name];
				if (Object.is(value, config[name])) continue;
				next ??= { ...config };
				(next as unknown as Record<string, unknown>)[name] = value;
				if (SHADER_KEYS.includes(name)) shadersDirty = true;
			}
			if (!next) return;
			config = next;
			scheduleFlush();
		},
		setAttributeUniforms(uniforms) {
			attributeUniforms = uniforms;
			scheduleFlush();
		},
		connect,
		disconnect,
		snapshot,
		record,
	};
}
