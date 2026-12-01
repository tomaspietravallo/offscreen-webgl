/** Where the engine runs, behind every session. */
import type { EngineEvent, EngineInit } from '../engine';
import type { OffscreenWebGLError } from '../errors';
import type { Result } from '../fx/result';

export type Outcome = Promise<Result<unknown, OffscreenWebGLError>>;

export interface Backend {
	readonly mode: 'worker' | 'main-thread';
	init(init: EngineInit): Result<void, OffscreenWebGLError>;
	call(proxyId: string, method: string, args: unknown[]): Outcome;
	run(proxyId: string, key: string, source: string, onEachFrame: boolean): Outcome;
	release(canvasId: string): void;
}

/** Delivers an event to one session, or to all of them when `proxyId` is null. */
export type Notify = (proxyId: string | null, event: EngineEvent) => void;
