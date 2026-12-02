import { describe, expect, it, vi } from 'vitest';
import * as Result from '../../packages/core/src/fx/result';
import { pipe } from '../../packages/core/src/fx/pipe';
import { createScope, createSerialScope, listen } from '../../packages/core/src/fx/scope';

describe('Result', () => {
	it('tags successes and failures', () => {
		expect(Result.ok(0)).toEqual({ _tag: 'Ok', value: 0 });
		expect(Result.err('x')).toEqual({ _tag: 'Err', error: 'x' });
		expect(Result.isOk(Result.ok(1))).toBe(true);
		expect(Result.isErr(Result.err(1))).toBe(true);
		expect(Result.isResult(Result.unit)).toBe(true);
		expect(Result.isResult({ data: 1, error: null })).toBe(false);
	});

	it('composes with pipe', () => {
		const double = (value: number) => value * 2;
		expect(pipe(Result.ok(2), Result.map(double))).toEqual(Result.ok(4));
		expect(pipe(Result.err<string>('no') as Result.Result<number, string>, Result.map(double))).toEqual(Result.err('no'));
		expect(
			pipe(
				Result.ok(2),
				Result.flatMap((value) => (value > 1 ? Result.err('big') : Result.ok(value)))
			)
		).toEqual(Result.err('big'));
		expect(
			pipe(
				Result.err('a'),
				Result.mapError((error) => `${error}!`)
			)
		).toEqual(Result.err('a!'));
		const describe = Result.match({ onOk: (value: number) => `ok ${value}`, onErr: (error: string) => `err ${error}` });
		expect(describe(Result.ok(1))).toBe('ok 1');
		expect(describe(Result.err('x'))).toBe('err x');
		expect(
			pipe(
				Result.err('x'),
				Result.getOrElse(() => 0)
			)
		).toBe(0);
	});

	it('collects results and returns the first failure', () => {
		expect(Result.all([Result.ok(1), Result.ok(2)])).toEqual(Result.ok([1, 2]));
		expect(Result.all([Result.ok(1), Result.err('a'), Result.err('b')])).toEqual(Result.err('a'));
	});

	it('captures thrown and rejected errors', async () => {
		const boom = new Error('boom');
		expect(
			Result.tryCatch(
				() => {
					throw boom;
				},
				(cause) => ({ cause })
			)
		).toEqual(Result.err({ cause: boom }));
		await expect(Result.fromPromise(Promise.reject(boom), String)).resolves.toEqual(Result.err('Error: boom'));
		await expect(Result.fromPromise(Promise.resolve(1), String)).resolves.toEqual(Result.ok(1));
		expect(() => Result.getOrThrow(Result.err(boom))).toThrow(boom);
	});
});

describe('Scope', () => {
	it('runs finalizers once, in reverse order, and collects their errors', () => {
		const scope = createScope();
		const calls: string[] = [];
		scope.add(() => calls.push('a'));
		scope.add(() => {
			throw new Error('b');
		});
		scope.add(() => calls.push('c'));
		const errors = scope.close();
		expect(calls).toEqual(['c', 'a']);
		expect(errors).toHaveLength(1);
		expect(scope.close()).toEqual([]);
		scope.add(() => calls.push('late'));
		expect(calls).toEqual(['c', 'a', 'late']);
	});

	it('closes children with their parent and forgets children closed early', () => {
		const parent = createScope();
		const child = parent.fork();
		const finalizer = vi.fn();
		child.add(finalizer);
		child.close();
		parent.close();
		expect(finalizer).toHaveBeenCalledTimes(1);
		const other = createScope();
		const nested = other.fork();
		other.close();
		expect(nested.closed).toBe(true);
	});

	it('serial scopes replace their previous child', () => {
		const parent = createScope();
		const serial = createSerialScope(parent);
		const first = vi.fn();
		serial.replace().add(first);
		const second = vi.fn();
		serial.replace().add(second);
		expect(first).toHaveBeenCalledTimes(1);
		expect(second).not.toHaveBeenCalled();
		parent.close();
		expect(second).toHaveBeenCalledTimes(1);
	});

	it('removes listeners on close', () => {
		const target = new EventTarget();
		const listener = vi.fn();
		const scope = createScope();
		listen(scope, target, 'ping', listener);
		target.dispatchEvent(new Event('ping'));
		scope.close();
		target.dispatchEvent(new Event('ping'));
		expect(listener).toHaveBeenCalledTimes(1);
	});
});
