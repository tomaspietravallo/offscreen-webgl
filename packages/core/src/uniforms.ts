import { OffscreenWebGLError } from './errors';
import { err, ok, type Result } from './fx/result';

const managedUniforms = ['u_resolution', 'u_time', 'u_frame'] as const;
export type ManagedUniformName = (typeof managedUniforms)[number];
export type NoManagedUniforms = Partial<Record<ManagedUniformName, never>>;

export const isManagedUniform = (name: string): name is ManagedUniformName => (managedUniforms as readonly string[]).includes(name);

export type WebGLUniformName = `u_${string}`;
/** Booleans are sent as 0 or 1. Vectors, matrices (column-major) and arrays are flat. */
export type UniformComponent = number | boolean;
export type UniformValue = UniformComponent | UniformComponent[];
export type UniformRecord = Record<WebGLUniformName, UniformValue>;

export const isUniformName = (name: string): name is WebGLUniformName => name.startsWith('u_');

export const cloneUniform = (value: UniformValue): UniformValue => (Array.isArray(value) ? [...value] : value);

export const cloneUniforms = (values: Readonly<Record<string, UniformValue | readonly UniformComponent[]>>): UniformRecord =>
	Object.fromEntries(Object.entries(values).map(([name, value]) => [name, Array.isArray(value) ? [...value] : value])) as UniformRecord;

export function uniformValuesEqual(
	a: UniformValue | readonly UniformComponent[] | undefined,
	b: UniformValue | readonly UniformComponent[] | undefined
): boolean {
	if (a === b) return true;
	if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
	return a.every((component, index) => component === b[index]);
}

/** The entries of `next` whose values differ from `previous`. */
export const diffUniforms = (previous: Readonly<UniformRecord>, next: Readonly<UniformRecord>): UniformRecord =>
	Object.fromEntries(Object.entries(next).filter(([name, value]) => !uniformValuesEqual(previous[name as WebGLUniformName], value)));

export const isEmpty = (record: object): boolean => Object.keys(record).length === 0;

const parseComponent = (part: string): UniformComponent => (part === 'true' ? true : part === 'false' ? false : Number(part));

/**
 * Parses a uniform from an HTML attribute: `"1.5"` or `"true"` is a scalar, while `"1, 0, 0"` or
 * `"1 0 0"` is a vector, matrix or array.
 */
export function parseUniformAttribute(name: string, raw: string): Result<UniformValue, OffscreenWebGLError> {
	const parts = raw
		.trim()
		.split(/[\s,]+/)
		.filter(Boolean);
	const values = parts.map(parseComponent);
	if (!parts.length || values.some((value) => Number.isNaN(value))) {
		return err(
			new OffscreenWebGLError(
				'invalid-input',
				`Attribute ${name}="${raw}" must be a number, a boolean, or numbers separated by commas or spaces`
			)
		);
	}
	return ok(parts.length === 1 && !raw.includes(',') ? values[0] : values);
}
