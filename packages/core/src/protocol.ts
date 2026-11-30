/**
 * Messages exchanged between the runtime and the renderer host. The host runs in a worker or, in
 * main-thread mode, in-process; the protocol is the same either way.
 */
import type { SerializedOffscreenWebGLError } from './errors';
import type { RemoteMethod } from './renderer/renderer';

/** Main thread → worker. */
export type Command =
	| { type: 'INIT'; proxyId: string; canvasId: string; output?: OffscreenCanvas | HTMLCanvasElement; width: number; height: number }
	| { type: 'RELEASE'; canvasId: string }
	| { type: 'CALL_METHOD'; proxyId: string; id?: string; method: RemoteMethod; args: unknown[]; async?: boolean }
	| { type: 'EVAL_FN'; proxyId: string; key: string; id?: string; fn: string; onEachFrame?: boolean; async?: boolean }
	| { type: 'BATCH'; messages: Command[] };

/** Worker → main thread. */
export type Reply =
	| { type: 'RESPONSE'; id: string; result?: unknown }
	| { type: 'ERROR'; id?: string; proxyId?: string; error: SerializedOffscreenWebGLError }
	| { type: 'CONTEXT'; proxyId: string; lost: boolean };

/** Commands that target a single session and are processed in order. */
export type SessionCommand = Extract<Command, { proxyId: string }>;

export type WorkerMessages = Command | Reply;
