/** Adapts the engine to worker messages. Replies are batched per microtask. */
import type { CaptureModule } from '../capture/capture';
import { createEngine } from '../engine';
import { OffscreenWebGLError } from '../errors';
import type { Command, Reply } from '../protocol';
import { isErr, type Result } from '../fx/result';

const errorReply = (id: string, cause: unknown): Reply => ({ type: 'ERROR', id, error: OffscreenWebGLError.from(cause).toJSON() });

export function createWorkerHost(post: (reply: Reply) => void): { dispatch(command: Command): void } {
	let outbox: Reply[] = [];
	const recordings = new Map<string, AbortController>();

	// A reply whose value cannot be cloned turns into an error for that call only.
	const postOne = (reply: Reply) => {
		try {
			post(reply);
		} catch (cause) {
			if (reply.type === 'RESPONSE') post(errorReply(reply.id, cause));
		}
	};

	const flush = () => {
		const replies = outbox;
		outbox = [];
		if (replies.length > 1) {
			try {
				return post({ type: 'BATCH', replies });
			} catch {
				// Retried individually below.
			}
		}
		replies.forEach(postOne);
	};

	const send = (reply: Reply) => {
		outbox.push(reply);
		if (outbox.length === 1) queueMicrotask(flush);
	};

	const answer = (id: string) => (result: Result<unknown, OffscreenWebGLError>) =>
		send(isErr(result) ? errorReply(id, result.error) : { type: 'RESPONSE', id, result: result.value });

	// Fetched the first time a session captures. The published build loads a standalone file next to
	// worker.js by URL, which bundlers copy as an asset, so the worker itself never needs code splitting.
	const loadCapture = (): Promise<CaptureModule> =>
		import.meta.env.OFFSCREEN_WEBGL_LIBRARY
			? import(/* @vite-ignore */ /* webpackIgnore: true */ new URL('./worker-capture.js', import.meta.url).href)
			: import('../capture/capture');

	const engine = createEngine({
		onEvent: (proxyId, event) =>
			send({ type: 'EVENT', proxyId, event: event.type === 'error' ? { type: 'error', error: event.error.toJSON() } : event }),
	});

	const dispatch = (command: Command): void => {
		switch (command?.type) {
			case 'BATCH':
				return command.messages.forEach(dispatch);
			case 'RELEASE':
				return engine.release(command.canvasId);
			case 'INIT':
				return engine.init(command);
			case 'CALL_METHOD':
				return void engine.call(command.proxyId, command.method, command.args).then(answer(command.id));
			case 'EVAL_FN':
				return void engine.run(command.proxyId, command.key, command.fn, command.onEachFrame).then(answer(command.id));
			case 'SNAPSHOT':
				return void engine.snapshot(command.proxyId, command.options, loadCapture).then(answer(command.id));
			case 'RECORD': {
				const { id } = command;
				const controller = new AbortController();
				recordings.set(id, controller);
				return void engine
					.record(
						command.proxyId,
						command.settings,
						{
							signal: controller.signal,
							onProgress: (progress) => send({ type: 'PROGRESS', id, progress }),
						},
						loadCapture
					)
					.then((result) => {
						recordings.delete(id);
						answer(id)(result);
					});
			}
			case 'CANCEL':
				return recordings.get(command.id)?.abort();
		}
	};

	return { dispatch };
}
