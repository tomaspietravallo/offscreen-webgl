/** Messages between a worker-backed session and the worker host. */
import type { RecordProgress, RecordSettings, SnapshotOptions } from './capture/options';
import type { SerializedOffscreenWebGLError } from './errors';

export type Command =
	| { type: 'INIT'; proxyId: string; canvasId: string; output?: OffscreenCanvas; width: number; height: number }
	| { type: 'RELEASE'; canvasId: string }
	| { type: 'CALL_METHOD'; proxyId: string; id: string; method: string; args: unknown[] }
	| { type: 'EVAL_FN'; proxyId: string; id: string; key: string; fn: string; onEachFrame: boolean }
	| { type: 'SNAPSHOT'; proxyId: string; id: string; options: SnapshotOptions }
	| { type: 'RECORD'; proxyId: string; id: string; settings: RecordSettings }
	/** Aborts the `RECORD` with this id. */
	| { type: 'CANCEL'; id: string }
	| { type: 'BATCH'; messages: Command[] };

export type Reply =
	| { type: 'RESPONSE'; id: string; result?: unknown }
	| { type: 'ERROR'; id: string; error: SerializedOffscreenWebGLError }
	| { type: 'PROGRESS'; id: string; progress: RecordProgress }
	| {
			type: 'EVENT';
			proxyId: string;
			event: { type: 'error'; error: SerializedOffscreenWebGLError } | { type: 'context-restored' };
	  }
	| { type: 'BATCH'; replies: Reply[] }
	/** Sent once when the worker script has loaded. */
	| { type: 'READY' };
