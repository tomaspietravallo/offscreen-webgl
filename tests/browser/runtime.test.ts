import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_FS_SHADER, DEFAULT_VS_SHADER } from '../../packages/core/src/defaults';
import { OffscreenWebGLError } from '../../packages/core/src/errors';
import { REMOTE_METHODS } from '../../packages/core/src/renderer/renderer';
import { createRuntime, type RuntimeMode, type Session } from '../../packages/core/src/runtime';
import { getOrThrow, type Result } from '../../packages/core/src/fx/result';

const errorOf = (result: Result<unknown, OffscreenWebGLError>) => (result._tag === 'Err' ? result.error : null);

describe.each<Exclude<RuntimeMode, 'auto'>>(['worker', 'main-thread'])('runtime sessions (%s)', (mode) => {
	const runtime = createRuntime({ mode });
	const connect = (): Session => getOrThrow(runtime.connect(document.createElement('canvas')));

	it('reports the transport it uses', () => {
		const session = connect();
		expect(runtime.mode).toBe(mode);
		return session.destroy();
	});

	it('orders calls and resolves shader errors as values', async () => {
		const session = connect();
		try {
			const results = await Promise.all([
				session.setVertexShader(DEFAULT_VS_SHADER),
				session.setFragmentShaders([DEFAULT_FS_SHADER]),
			]);
			expect(results.map((result) => result._tag)).toEqual(['Ok', 'Ok']);
			expect((await session.setupWholeScreenQuad())._tag).toBe('Ok');
			expect((await session.paintCanvas())._tag).toBe('Ok');
			const error = errorOf(await session.setFragmentShaders(['invalid shader']));
			expect(error).toBeInstanceOf(OffscreenWebGLError);
			expect(error).toMatchObject({ kind: 'compile' });
			expect(error!.message).toMatch(/^Fragment shader failed to compile:\n\S/);
			expect((session as unknown as Record<string, unknown>).nonexistent).toBeUndefined();
		} finally {
			await session.destroy();
		}
	});

	it('waits for asynchronous callbacks before processing later calls', async () => {
		const session = connect();
		try {
			const first = session.runOnContext('first', async () => {
				await new Promise((resolve) => setTimeout(resolve, 30));
				(globalThis as any).sessionOrder = 42;
			});
			const second = session.runOnContext('second', () => (globalThis as any).sessionOrder);
			await first;
			await expect(second).resolves.toEqual({ _tag: 'Ok', value: 42 });
		} finally {
			delete (globalThis as any).sessionOrder;
			await session.destroy();
		}
	});

	it('returns callback results without JSON encoding', async () => {
		const session = connect();
		try {
			await expect(session.runOnContext('value', () => ({ value: 42 }))).resolves.toEqual({ _tag: 'Ok', value: { value: 42 } });
		} finally {
			await session.destroy();
		}
	});

	it('returns call errors as values and routes frame-loop errors to the session that caused them', async () => {
		const failing = connect();
		const healthy = connect();
		const events = vi.fn();
		const healthyEvents = vi.fn();
		failing.subscribe((event) => event.type === 'error' && events(event.error));
		healthy.subscribe(healthyEvents);
		try {
			const [vertex, once] = await Promise.all([
				failing.setVertexShader('invalid'),
				failing.runOnContext('f_once', () => {
					throw new Error('once');
				}),
				failing.runOnContext(
					'f_each_frame',
					() => {
						throw new Error('every frame');
					},
					true
				),
				failing.setFrameRate(120),
			]);
			expect(errorOf(vertex)).toMatchObject({ kind: 'compile', message: expect.stringMatching(/^Vertex shader failed to compile/) });
			expect(errorOf(once)).toMatchObject({ kind: 'callback', message: 'f_once threw' });
			for (const result of [vertex, once]) expect(errorOf(result)).toBeInstanceOf(OffscreenWebGLError);

			await vi.waitFor(() => expect(events).toHaveBeenCalledTimes(1));
			await new Promise((resolve) => setTimeout(resolve, 100));
			expect(events).toHaveBeenCalledTimes(1);
			expect(events.mock.calls[0][0]).toMatchObject({ kind: 'callback', message: 'f_each_frame threw' });
			await healthy.paintCanvas();
			expect(healthyEvents).not.toHaveBeenCalled();
		} finally {
			await Promise.all([failing.destroy(), healthy.destroy()]);
		}
	});

	it('exposes the same renderer method names in both modes', () => {
		const session = connect();
		try {
			for (const method of REMOTE_METHODS) expect(typeof session[method]).toBe('function');
			expect(typeof session.runOnContext).toBe('function');
		} finally {
			void session.destroy();
		}
	});

	it('rejects work after destroy without throwing', async () => {
		const session = connect();
		await session.destroy();
		await expect(session.destroy()).resolves.toMatchObject({ _tag: 'Ok' });
		expect(errorOf(await session.paintCanvas())).toMatchObject({ kind: 'invalid-state' });
	});
});

describe('runtime transport selection', () => {
	const missingWorker = () => new Worker(new URL('/missing-worker.js', location.href), { type: 'module' });
	const render = async (session: Session) => {
		const results = await Promise.all([
			session.setVertexShader(DEFAULT_VS_SHADER),
			session.setFragmentShaders([DEFAULT_FS_SHADER]),
			session.setupWholeScreenQuad(),
			session.paintCanvas(),
		]);
		return results.map((result) => result._tag);
	};

	it('uses the worker once its script has loaded', async () => {
		const runtime = createRuntime();
		const session = getOrThrow(runtime.connect(document.createElement('canvas')));
		expect(runtime.mode).toBeNull();
		expect(await render(session)).toEqual(['Ok', 'Ok', 'Ok', 'Ok']);
		expect(runtime.mode).toBe('worker');
		await session.destroy();
	});

	it('falls back to the main thread, keeping queued calls, when the worker script fails to load', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const runtime = createRuntime({ createWorker: missingWorker });
		const canvas = document.createElement('canvas');
		const session = getOrThrow(runtime.connect(canvas));
		expect(await render(session)).toEqual(['Ok', 'Ok', 'Ok', 'Ok']);
		expect(runtime.mode).toBe('main-thread');
		// The canvas was never transferred, so the main thread could draw into it.
		expect(canvas.getContext('2d')).not.toBeNull();
		expect(consoleError).not.toHaveBeenCalled();
		await session.destroy();
		consoleError.mockRestore();
	});

	it('reports a worker that fails to load when worker mode is forced', async () => {
		const runtime = createRuntime({ mode: 'worker', createWorker: missingWorker });
		const session = getOrThrow(runtime.connect(document.createElement('canvas')));
		expect(errorOf(await session.paintCanvas())).toMatchObject({ kind: 'worker' });
	});

	it('falls back to the main thread when the worker cannot be created', () => {
		const runtime = createRuntime({
			createWorker: () => {
				throw new Error('blocked by CSP');
			},
		});
		expect(runtime.prewarm()._tag).toBe('Ok');
		expect(runtime.mode).toBe('main-thread');
	});

	it('fails explicitly when worker mode is forced but unavailable', () => {
		const runtime = createRuntime({
			mode: 'worker',
			createWorker: () => {
				throw new Error('blocked by CSP');
			},
		});
		expect(errorOf(runtime.prewarm())).toMatchObject({ kind: 'worker', message: 'blocked by CSP' });
		expect(runtime.mode).toBeNull();
	});
});
