import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_FS_SHADER, DEFAULT_VS_SHADER } from '../../packages/core/src/defaults';
import { OffscreenWebGLError } from '../../packages/core/src/errors';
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
				session.request('setVertexShader', DEFAULT_VS_SHADER),
				session.request('setFragmentShaders', [DEFAULT_FS_SHADER]),
			]);
			expect(results.map((result) => result._tag)).toEqual(['Ok', 'Ok']);
			expect((await session.request('setupWholeScreenQuad'))._tag).toBe('Ok');
			expect((await session.request('paintCanvas'))._tag).toBe('Ok');
			const error = errorOf(await session.request('setFragmentShaders', ['invalid shader']));
			expect(error).toBeInstanceOf(OffscreenWebGLError);
			expect(error).toMatchObject({ kind: 'compile' });
			expect(error!.message).toMatch(/^Fragment shader failed to compile:\n\S/);
			expect(errorOf(await session.request('nonexistent' as never))?.message).toMatch('not found');
		} finally {
			await session.destroy();
		}
	});

	it('waits for asynchronous callbacks before processing later calls', async () => {
		const session = connect();
		try {
			const first = session.runAsync('first', async () => {
				await new Promise((resolve) => setTimeout(resolve, 30));
				(globalThis as any).sessionOrder = 42;
			});
			const second = session.runAsync('second', () => (globalThis as any).sessionOrder);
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
			await expect(session.runAsync('value', () => ({ value: 42 }))).resolves.toEqual({ _tag: 'Ok', value: { value: 42 } });
		} finally {
			await session.destroy();
		}
	});

	it('routes errors from fire-and-forget calls and the frame loop to the session that caused them', async () => {
		const failing = connect();
		const healthy = connect();
		const failures = vi.fn();
		const healthyEvents = vi.fn();
		failing.subscribe((event) => event.type === 'error' && failures(event.error));
		healthy.subscribe(healthyEvents);
		try {
			failing.call('setVertexShader', 'invalid');
			failing.run('f_once', () => {
				throw new Error('once');
			});
			failing.run(
				'f_each_frame',
				() => {
					throw new Error('every frame');
				},
				true
			);
			failing.call('setFrameRate', 120);
			await vi.waitFor(() => expect(failures).toHaveBeenCalledTimes(3));
			await new Promise((resolve) => setTimeout(resolve, 100));
			expect(failures).toHaveBeenCalledTimes(3);
			const errors = failures.mock.calls.map(([error]) => error as OffscreenWebGLError);
			for (const error of errors) expect(error).toBeInstanceOf(OffscreenWebGLError);
			expect(errors.map(({ kind, message }) => ({ kind, message: message.split(':')[0] }))).toEqual([
				{ kind: 'compile', message: 'Vertex shader failed to compile' },
				{ kind: 'callback', message: 'f_once threw' },
				{ kind: 'callback', message: 'f_each_frame threw' },
			]);
			await healthy.request('paintCanvas');
			expect(healthyEvents).not.toHaveBeenCalled();
		} finally {
			await Promise.all([failing.destroy(), healthy.destroy()]);
		}
	});

	it('rejects work after destroy without throwing', async () => {
		const session = connect();
		await session.destroy();
		await expect(session.destroy()).resolves.toMatchObject({ _tag: 'Ok' });
		expect(errorOf(await session.request('paintCanvas'))).toMatchObject({ kind: 'invalid-state' });
	});
});

describe('runtime transport selection', () => {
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
