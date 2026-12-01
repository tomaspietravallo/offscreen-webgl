/**
 * Runs the engine in a Web Worker loaded from `worker.js` next to the entry, the standard pattern
 * bundlers follow and that needs no `blob:` CSP source. Calls and replies are batched per microtask.
 */
import type { RecordHooks } from '../capture/capture';
import type { RecordProgress, RecordSettings, SnapshotOptions } from '../capture/options';
import type { EngineInit } from '../engine';
import { OffscreenWebGLError } from '../errors';
import type { Command, Reply } from '../protocol';
import { err, ok, tryCatch, type Result } from '../fx/result';
import type { Backend, Captured, Notify, Outcome } from './backend';

const createDefaultWorker = () => new Worker(new URL('../worker/webgl.worker.ts', import.meta.url), { type: 'module' });

export interface WorkerBackend extends Backend {
	/** True once the worker script has loaded; false if it failed to load first (e.g. a 404 or CSP block). */
	readonly loaded: Promise<boolean>;
	terminate(): void;
}

export const supportsWorkerRendering = (): boolean =>
	typeof Worker !== 'undefined' &&
	typeof OffscreenCanvas !== 'undefined' &&
	typeof HTMLCanvasElement !== 'undefined' &&
	typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function';

const carriesSharedMemory = (args: unknown[]) =>
	typeof SharedArrayBuffer === 'function' &&
	args.some((arg) => !!arg && typeof arg === 'object' && (arg as { buffer?: unknown }).buffer instanceof SharedArrayBuffer);

export function workerBackend(
	notify: Notify,
	createWorker: () => Worker = createDefaultWorker
): Result<WorkerBackend, OffscreenWebGLError> {
	if (!supportsWorkerRendering())
		return err(new OffscreenWebGLError('unsupported', 'Web Workers with OffscreenCanvas are not supported'));
	return tryCatch(() => {
		const worker = createWorker();
		const pending = new Map<string, (result: Result<unknown, OffscreenWebGLError>) => void>();
		const progress = new Map<string, (progress: RecordProgress) => void>();
		let queue: Extract<Command, { id: string }>[] = [];
		let failure: OffscreenWebGLError | null = null;
		let counter = 0;
		let ready = false;
		let setLoaded: (loaded: boolean) => void = () => undefined;
		const loaded = new Promise<boolean>((resolve) => (setLoaded = resolve));

		const settle = (id: string, result: Result<unknown, OffscreenWebGLError>) => {
			pending.get(id)?.(result);
			pending.delete(id);
		};

		const onReply = (reply: Reply): void => {
			if (reply.type === 'READY') setLoaded((ready = true));
			else if (reply.type === 'BATCH') reply.replies.forEach(onReply);
			else if (reply.type === 'RESPONSE') settle(reply.id, ok(reply.result));
			else if (reply.type === 'ERROR') settle(reply.id, err(OffscreenWebGLError.from(reply.error)));
			else if (reply.type === 'PROGRESS') progress.get(reply.id)?.(reply.progress);
			else
				notify(
					reply.proxyId,
					reply.event.type === 'error' ? { type: 'error', error: OffscreenWebGLError.from(reply.event.error) } : reply.event
				);
		};

		worker.onmessage = (event: MessageEvent<Reply>) => onReply(event.data);
		worker.onerror = (event) => {
			const error = new OffscreenWebGLError('worker', event.message || 'WebGL worker failed', event.error);
			failure = error;
			pending.forEach((_, id) => settle(id, err(error)));
			setLoaded(false);
			// Before the script loads, the failed calls carry the error; nothing else is running yet.
			if (ready) notify(null, { type: 'error', error });
		};

		const post = (message: Command) => {
			try {
				worker.postMessage(message);
			} catch (cause) {
				if ('id' in message) settle(message.id, err(OffscreenWebGLError.from(cause)));
			}
		};

		// If a batch cannot be cloned, resend its calls one by one so only the offending call fails.
		const flush = () => {
			const messages = queue;
			queue = [];
			if (messages.length > 1) {
				try {
					return worker.postMessage({ type: 'BATCH', messages } satisfies Command);
				} catch {
					// Retried individually below.
				}
			}
			messages.forEach(post);
		};

		const request = (command: Extract<Command, { id: string }>): Outcome =>
			new Promise((resolve) => {
				if (failure) return resolve(err(failure));
				pending.set(command.id, resolve);
				// Shared memory can be dropped silently (`messageerror`), so it travels alone.
				if (command.type === 'CALL_METHOD' && carriesSharedMemory(command.args)) return (flush(), post(command));
				enqueue(command);
			});

		const enqueue = (command: Extract<Command, { id: string }>) => {
			queue.push(command);
			if (queue.length === 1) queueMicrotask(flush);
		};

		return {
			mode: 'worker' as const,
			loaded,
			terminate: () => worker.terminate(),
			init: (init: EngineInit) =>
				tryCatch(() => {
					flush();
					const output = init.output as OffscreenCanvas | undefined;
					worker.postMessage({ type: 'INIT', ...init, output } satisfies Command, output ? [output] : []);
				}, OffscreenWebGLError.as('worker')),
			call: (proxyId: string, method: string, args: unknown[]) =>
				request({ type: 'CALL_METHOD', proxyId, id: `${++counter}`, method, args }),
			run: (proxyId: string, key: string, fn: string, onEachFrame: boolean) =>
				request({ type: 'EVAL_FN', proxyId, id: `${++counter}`, key, fn, onEachFrame }),
			release: (canvasId: string) => post({ type: 'RELEASE', canvasId }),
			snapshot: (proxyId: string, options: SnapshotOptions) =>
				request({ type: 'SNAPSHOT', proxyId, id: `${++counter}`, options }) as Captured,
			record: async (proxyId: string, settings: RecordSettings, { signal, onProgress }: RecordHooks) => {
				const id = `${++counter}`;
				const cancel = () => enqueue({ type: 'CANCEL', id });
				if (onProgress) progress.set(id, onProgress);
				signal?.addEventListener('abort', cancel, { once: true });
				const result = await (request({ type: 'RECORD', proxyId, id, settings }) as Captured);
				progress.delete(id);
				signal?.removeEventListener('abort', cancel);
				return result;
			},
		};
	}, OffscreenWebGLError.as('worker'));
}
