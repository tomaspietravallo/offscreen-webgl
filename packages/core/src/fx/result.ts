/**
 * A tiny, dependency-free take on Effect's `Either`: expected failures are values, not exceptions.
 *
 * Programmer mistakes ("defects" in Effect terms) may still throw. Everything that can fail at
 * runtime for reasons outside the caller's control (compilation, network, context loss, missing
 * browser features) is modelled as `Result<A, E>` and handled explicitly.
 */

export interface Ok<A> {
	readonly _tag: 'Ok';
	readonly value: A;
}

export interface Err<E> {
	readonly _tag: 'Err';
	readonly error: E;
}

export type Result<A, E = Error> = Ok<A> | Err<E>;

export const ok = <A>(value: A): Ok<A> => ({ _tag: 'Ok', value });

export const err = <E>(error: E): Err<E> => ({ _tag: 'Err', error });

export const unit: Ok<void> = ok(undefined);

export const isOk = <A, E>(result: Result<A, E>): result is Ok<A> => result._tag === 'Ok';

export const isErr = <A, E>(result: Result<A, E>): result is Err<E> => result._tag === 'Err';

export const isResult = (value: unknown): value is Result<unknown, unknown> =>
	!!value &&
	typeof value === 'object' &&
	((value as Result<unknown, unknown>)._tag === 'Ok' || (value as Result<unknown, unknown>)._tag === 'Err');

export const map =
	<A, B>(f: (value: A) => B) =>
	<E>(result: Result<A, E>): Result<B, E> =>
		isOk(result) ? ok(f(result.value)) : result;

export const mapError =
	<E, F>(f: (error: E) => F) =>
	<A>(result: Result<A, E>): Result<A, F> =>
		isErr(result) ? err(f(result.error)) : result;

export const flatMap =
	<A, B, F>(f: (value: A) => Result<B, F>) =>
	<E>(result: Result<A, E>): Result<B, E | F> =>
		isOk(result) ? f(result.value) : result;

export const match =
	<A, E, B, C = B>(cases: { onOk: (value: A) => B; onErr: (error: E) => C }) =>
	(result: Result<A, E>): B | C =>
		isOk(result) ? cases.onOk(result.value) : cases.onErr(result.error);

export const getOrElse =
	<E, B>(onErr: (error: E) => B) =>
	<A>(result: Result<A, E>): A | B =>
		isOk(result) ? result.value : onErr(result.error);

/** Escapes back into exception land, for the few boundaries that require throwing. */
export const getOrThrow = <A, E>(result: Result<A, E>): A => {
	if (isOk(result)) return result.value;
	// Deliberate: E is whatever the Result carries, usually an Error subclass.
	// eslint-disable-next-line @typescript-eslint/only-throw-error
	throw result.error;
};

/** Collects every success, or returns the first failure. */
export const all = <A, E>(results: readonly Result<A, E>[]): Result<A[], E> => {
	const failure = results.find(isErr);
	return failure ?? ok(results.map((result) => (result as Ok<A>).value));
};

/** Runs `f` and captures anything it throws as a typed failure. */
export const tryCatch = <A, E>(f: () => A, onThrow: (cause: unknown) => E): Result<A, E> => {
	try {
		return ok(f());
	} catch (cause) {
		return err(onThrow(cause));
	}
};

/** Settles a promise into a Result. The returned promise never rejects. */
export const fromPromise = <A, E>(promise: PromiseLike<A>, onReject: (cause: unknown) => E): Promise<Result<A, E>> =>
	Promise.resolve(promise).then(ok, (cause: unknown) => err(onReject(cause)));
