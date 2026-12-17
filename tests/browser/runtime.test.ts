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

	it('passes opt-in context attributes to the shared WebGL context', async () => {
		const contextAttributes = { antialias: true, depth: true, stencil: true };
		const runtime = createRuntime({ mode, contextAttributes });
		const postMessage = vi.spyOn(Worker.prototype, 'postMessage');
		const getContext = vi.spyOn(OffscreenCanvas.prototype, 'getContext');
		const session = getOrThrow(runtime.connect(document.createElement('canvas')));
		try {
			await expect(session.setVertexShader(DEFAULT_VS_SHADER)).resolves.toMatchObject({ _tag: 'Ok' });
			if (mode === 'worker') {
				expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'INIT', contextAttributes }), expect.any(Array));
			} else {
				expect(getContext).toHaveBeenCalledWith('webgl2', contextAttributes);
			}
		} finally {
			await session.destroy();
			getContext.mockRestore();
			postMessage.mockRestore();
		}
	});

	it('orders calls and resolves shader errors as values', async () => {
		const session = connect();
		try {
			const vertexURL = `data:text/plain,${encodeURIComponent(DEFAULT_VS_SHADER)}`;
			const results = await Promise.all([session.setRemoteVertexShader(vertexURL), session.setFragmentShaders([DEFAULT_FS_SHADER])]);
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

	it('exposes the same renderer method names in both modes', () => {
		const session = connect();
		try {
			for (const method of REMOTE_METHODS) expect(typeof session[method]).toBe('function');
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
