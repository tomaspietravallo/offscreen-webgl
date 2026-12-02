import * as ResultModule from './result';

/** Result combinators. `Result.ok`, `Result.err`, `Result.map`, `Result.match`, ... */
export const Result = ResultModule;
export type Result<A, E = Error> = ResultModule.Result<A, E>;
export type { Ok, Err } from './result';
export { pipe } from './pipe';
export { createScope, createSerialScope, acquireRelease, listen, delay, type Scope, type SerialScope, type Finalizer } from './scope';
