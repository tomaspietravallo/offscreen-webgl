/**
 * Structured resource management inspired by Effect's `Scope`.
 *
 * Every listener, observer, timer, subscription and worker session is registered on a scope when
 * it is acquired. Closing the scope releases everything in reverse acquisition order, exactly once,
 * even if some finalizers throw. Child scopes close with their parent, so a whole subtree of
 * resources can be torn down by closing its root.
 */

export type Finalizer = () => void;

export interface Scope {
	readonly closed: boolean;
	/** Registers a finalizer. If the scope is already closed, the finalizer runs immediately. */
	add(finalizer: Finalizer): void;
	/** Creates a child scope that is closed together with this one. */
	fork(): Scope;
	/** Runs all finalizers in reverse order. Returns the errors thrown by finalizers, if any. */
	close(): readonly unknown[];
}

export function createScope(): Scope {
	let finalizers: Finalizer[] = [];
	let closed = false;

	const runAll = (pending: readonly Finalizer[]): unknown[] =>
		pending.reduceRight<unknown[]>((errors, finalizer) => {
			try {
				finalizer();
				return errors;
			} catch (error) {
				return [...errors, error];
			}
		}, []);

	const scope: Scope = {
		get closed() {
			return closed;
		},
		add(finalizer) {
			if (closed) {
				runAll([finalizer]);
				return;
			}
			finalizers.push(finalizer);
		},
		fork() {
			const child = createScope();
			const release = () => void child.close();
			scope.add(release);
			// Drop the parent's reference once the child closes on its own, so long-lived parents
			// do not accumulate finalizers from short-lived children.
			child.add(() => {
				finalizers = finalizers.filter((finalizer) => finalizer !== release);
			});
			return child;
		},
		close() {
			if (closed) return [];
			closed = true;
			const pending = finalizers;
			finalizers = [];
			return runAll(pending);
		},
	};
	return scope;
}

/** Acquires a resource and registers its release on the scope in one step. */
export function acquireRelease<A>(scope: Scope, acquire: () => A, release: (resource: A) => void): A {
	const resource = acquire();
	scope.add(() => release(resource));
	return resource;
}

/** Adds an event listener that is removed when the scope closes. */
export function listen<K extends string>(
	scope: Scope,
	target: EventTarget,
	type: K,
	listener: (event: Event) => void,
	options?: boolean | AddEventListenerOptions
): void {
	acquireRelease(
		scope,
		() => target.addEventListener(type, listener, options),
		() => target.removeEventListener(type, listener, options)
	);
}

/** A timeout that is cleared when the scope closes. */
export function delay(scope: Scope, ms: number, run: () => void): void {
	acquireRelease(scope, () => setTimeout(run, ms), clearTimeout);
}

/**
 * Holds at most one child scope at a time. Replacing it closes the previous one first, which makes
 * "restart this effect when its inputs change" a one-liner.
 */
export interface SerialScope {
	/** Closes the current child (if any) and opens a fresh one under the parent scope. */
	replace(): Scope;
	/** Closes the current child (if any) without opening a new one. */
	clear(): void;
}

export function createSerialScope(parent: Scope): SerialScope {
	let current: Scope | null = null;
	const clear = () => {
		current?.close();
		current = null;
	};
	parent.add(clear);
	return {
		replace() {
			clear();
			current = parent.fork();
			return current;
		},
		clear,
	};
}
