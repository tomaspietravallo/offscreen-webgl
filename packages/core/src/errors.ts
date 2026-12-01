/**
 * Every failure surfaced by the library is an `OffscreenWebGLError` discriminated by `kind`, in the
 * spirit of Effect's tagged errors. It is a real `Error` subclass so it keeps stack traces and works
 * with `instanceof`, and it serialises to plain data so it can cross the worker boundary.
 */
export type OffscreenWebGLErrorKind =
	/** A shader failed to compile. The message includes the compiler log. */
	| 'compile'
	/** A program failed to link. The message includes the linker log. */
	| 'link'
	/** A remote shader could not be fetched, or its URL is invalid. */
	| 'fetch'
	/** The shared WebGL context was lost. Rendering resumes when it is restored. */
	| 'context-lost'
	/** A user `f_*` callback threw or rejected. */
	| 'callback'
	/** The worker crashed, is unavailable, or a message could not be delivered. */
	| 'worker'
	/** A required browser feature is missing (WebGL, Worker, OffscreenCanvas, ...). */
	| 'unsupported'
	/** A value passed to the library has the wrong shape. */
	| 'invalid-input'
	/** An operation was attempted in a state where it cannot run (e.g. before a shader exists). */
	| 'invalid-state'
	/** Releasing a resource failed. */
	| 'cleanup'
	/** Encoding a snapshot or a recording failed. */
	| 'encode'
	/** The operation was cancelled through its `AbortSignal`. */
	| 'aborted';

export interface SerializedOffscreenWebGLError {
	kind: OffscreenWebGLErrorKind;
	message: string;
	cause?: unknown;
}

export type ShaderStage = 'vertex' | 'fragment';

export interface ShaderDetails {
	group?: number;
	pass?: number;
	url?: string;
}

/** A cloneable description of a non-Error cause. */
const describe = (value: unknown): string => {
	if (typeof value === 'string') return value;
	try {
		return JSON.stringify(value) ?? typeof value;
	} catch {
		return Object.prototype.toString.call(value);
	}
};

const isSerialized = (value: unknown): value is SerializedOffscreenWebGLError =>
	!!value && typeof value === 'object' && !(value instanceof Error) && 'kind' in value && 'message' in value;

export class OffscreenWebGLError extends Error {
	public readonly _tag = 'OffscreenWebGLError' as const;
	public readonly kind: OffscreenWebGLErrorKind;

	constructor(kind: OffscreenWebGLErrorKind, message: string, cause?: unknown) {
		super(message, cause === undefined ? undefined : { cause });
		this.name = 'OffscreenWebGLError';
		this.kind = kind;
	}

	public toJSON(): SerializedOffscreenWebGLError {
		const cause = this.cause === undefined || this.cause instanceof Error ? this.cause : describe(this.cause);
		return cause === undefined ? { kind: this.kind, message: this.message } : { kind: this.kind, message: this.message, cause };
	}

	/**
	 * Normalises anything thrown or received from the worker into an `OffscreenWebGLError`. Errors
	 * from another copy of this class (e.g. the worker's capture module) keep their `kind`.
	 */
	public static from(error: unknown, kind: OffscreenWebGLErrorKind = 'worker'): OffscreenWebGLError {
		if (error instanceof OffscreenWebGLError) return error;
		if (error instanceof Error && (error as Partial<OffscreenWebGLError>)._tag === 'OffscreenWebGLError')
			return new OffscreenWebGLError((error as OffscreenWebGLError).kind, error.message, error.cause);
		if (isSerialized(error)) return new OffscreenWebGLError(error.kind, error.message, error.cause);
		return new OffscreenWebGLError(kind, error instanceof Error ? error.message : String(error), error);
	}

	/** Curried `from`, handy as the error mapper of `tryCatch` / `fromPromise`. */
	public static as(kind: OffscreenWebGLErrorKind): (error: unknown) => OffscreenWebGLError {
		return (error) => OffscreenWebGLError.from(error, kind);
	}
}

export const isOffscreenWebGLError = (value: unknown): value is OffscreenWebGLError => value instanceof OffscreenWebGLError;

/** True when the error wraps a `DataCloneError`, e.g. a `SharedArrayBuffer` the worker cannot receive. */
export const isDataCloneError = (error: OffscreenWebGLError): boolean =>
	typeof DOMException !== 'undefined' && error.cause instanceof DOMException && error.cause.name === 'DataCloneError';

export function shaderLabel(stage: ShaderStage, details: ShaderDetails = {}): string {
	const location = [
		details.group !== undefined ? `group ${details.group}` : '',
		details.pass !== undefined ? `pass ${details.pass}` : '',
		details.url ?? '',
	].filter(Boolean);
	return `${stage === 'vertex' ? 'Vertex' : 'Fragment'} shader${location.length ? ` (${location.join(', ')})` : ''}`;
}
