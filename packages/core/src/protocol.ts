/** Messages between a worker-backed session and the worker host. */
import type { SerializedOffscreenWebGLError } from './errors';
import type { EngineInit } from './engine';

export type Command =
	| ({ type: 'INIT'; output?: OffscreenCanvas } & Omit<EngineInit, 'output'>)
	| { type: 'RELEASE'; canvasId: string }
	| { type: 'CALL_METHOD'; proxyId: string; id: string; method: string; args: unknown[] }
	| { type: 'BATCH'; messages: Command[] };

export type Reply =
	| { type: 'RESPONSE'; id: string; result?: unknown }
	| { type: 'ERROR'; id: string; error: SerializedOffscreenWebGLError }
	| {
			type: 'EVENT';
			proxyId: string;
			event: { type: 'error'; error: SerializedOffscreenWebGLError } | { type: 'context-restored' };
	  }
	| { type: 'BATCH'; replies: Reply[] }
	/** Sent once when the worker script has loaded. */
	| { type: 'READY' };
