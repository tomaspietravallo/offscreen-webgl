import { getOrThrow, type Result } from '../../packages/core/src/fx/result';

/** Awaits a session call and throws its error if it failed, so test setup fails loudly. */
export const unwrap = async <A>(call: Promise<Result<A, unknown>>): Promise<A> => getOrThrow(await call);
