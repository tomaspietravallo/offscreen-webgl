/** Runs the engine in-process. */
import { createEngine } from '../engine';
import { OffscreenWebGLError } from '../errors';
import { err, ok, unit, type Result } from '../fx/result';
import type { Backend, Notify } from './backend';

export function mainThreadBackend(notify: Notify): Result<Backend, OffscreenWebGLError> {
	if (typeof document === 'undefined') return err(new OffscreenWebGLError('unsupported', 'Rendering requires a DOM'));
	const engine = createEngine({ onEvent: notify });
	return ok({ mode: 'main-thread', ...engine, init: (init) => (engine.init(init), unit) });
}
