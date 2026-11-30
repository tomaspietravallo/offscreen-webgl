import { OffscreenWebGLError } from './errors';
import { err, ok, type Result } from './fx/result';

export type WebGLUniformName = `u_${string}`;
export type UniformValue = number | number[];
export type UniformRecord = Record<WebGLUniformName, UniformValue>;

export const isUniformName = (name: string): name is WebGLUniformName => name.startsWith('u_');

export const cloneUniform = (value: UniformValue): UniformValue => (Array.isArray(value) ? [...value] : value);

export const cloneUniforms = (values: Readonly<Record<string, UniformValue | readonly number[]>>): UniformRecord =>
	Object.fromEntries(Object.entries(values).map(([name, value]) => [name, Array.isArray(value) ? [...value] : value])) as UniformRecord;

export function uniformValuesEqual(
	a: UniformValue | readonly number[] | undefined,
	b: UniformValue | readonly number[] | undefined
): boolean {
	if (a === b) return true;
	if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
	return a.every((component, index) => component === b[index]);
}

/** The entries of `next` whose values differ from `previous`. */
export const diffUniforms = (previous: Readonly<UniformRecord>, next: Readonly<UniformRecord>): UniformRecord =>
	Object.fromEntries(
		Object.entries(next).filter(([name, value]) => !uniformValuesEqual(previous[name as WebGLUniformName], value))
	) as UniformRecord;

export const isEmpty = (record: object): boolean => Object.keys(record).length === 0;

/**
 * Parses a uniform from an HTML attribute: `"1.5"` is a float, while `"1, 0, 0"` or `"1 0 0"` is a
 * vector of 1 to 4 components.
 */
export function parseUniformAttribute(name: string, raw: string): Result<UniformValue, OffscreenWebGLError> {
	const parts = raw
		.trim()
		.split(/[\s,]+/)
		.filter(Boolean);
	const numbers = parts.map(Number);
	if (!parts.length || parts.length > 4 || numbers.some((value) => Number.isNaN(value))) {
		return err(
			new OffscreenWebGLError(
				'invalid-input',
				`Attribute ${name}="${raw}" must be a number or 1 to 4 numbers separated by commas or spaces`
			)
		);
	}
	return ok(parts.length === 1 && !raw.includes(',') ? numbers[0] : numbers);
}
