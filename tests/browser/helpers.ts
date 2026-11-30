import type { RemoteMethod, RunOnWorkerContextFn, WebGLManager } from '../../packages/core/src/renderer/renderer';
import type { Session } from '../../packages/core/src/runtime';
import { getOrThrow } from '../../packages/core/src/fx/result';

type AsyncMethods = {
	[M in RemoteMethod as `${M}Async`]: (...args: Parameters<WebGLManager[M]>) => Promise<void>;
};

/**
 * Promise-style view of a session for tests: `fooAsync(...)` rejects on `Err`, `foo(...)` is
 * fire-and-forget. Keeps the older test bodies readable.
 */
export type PromisifiedSession = AsyncMethods & {
	session: Session;
	runOnContextAsync<T>(key: string, fn: RunOnWorkerContextFn<T>, onEachFrame?: boolean): Promise<Awaited<T>>;
	runOnContext(key: string, fn: RunOnWorkerContextFn, onEachFrame?: boolean): void;
	updateUniform(...args: Parameters<WebGLManager['updateUniform']>): void;
	destroyAsync(): Promise<void>;
};

export function promisify(session: Session): PromisifiedSession {
	return new Proxy({ session } as PromisifiedSession, {
		get(target, prop) {
			if (prop === 'session') return session;
			const name = String(prop);
			if (name === 'runOnContextAsync')
				return async (key: string, fn: RunOnWorkerContextFn, each?: boolean) => getOrThrow(await session.runAsync(key, fn, each));
			if (name === 'runOnContext') return (key: string, fn: RunOnWorkerContextFn, each?: boolean) => session.run(key, fn, each);
			if (name === 'destroyAsync') return async () => getOrThrow(await session.destroy());
			if (name.endsWith('Async'))
				return async (...args: unknown[]) => getOrThrow(await (session.request as any)(name.slice(0, -5), ...args));
			return (...args: unknown[]) => (session.call as any)(name, ...args);
		},
	});
}
