import { OffscreenWebGLError } from './errors';
import { isManagedUniform, type NoManagedUniforms, type UniformComponent, type UniformRecord, type WebGLUniformName } from './uniforms';

/** Booleans are stored as 0 or 1. Vectors, matrices and arrays are flat. */
export type UniformStreamValue = UniformComponent | ArrayLike<UniformComponent>;
type UniformValues = Record<WebGLUniformName, UniformStreamValue>;
type Snapshot = UniformRecord;
type Scalar<V> = V extends boolean ? UniformComponent : number;
type StreamValue<V> = V extends UniformComponent
	? Scalar<V>
	: V extends readonly UniformComponent[]
		? number extends V['length']
			? ArrayLike<UniformComponent>
			: { readonly [K in keyof V]: Scalar<V[K]> } | (ArrayBufferView & ArrayLike<number>)
		: ArrayLike<UniformComponent>;
export type UniformStreamValues<T extends UniformValues> = { [K in keyof T]: StreamValue<T[K]> };

/** `[name, components]` where 0 components means a scalar float. */
type Layout = readonly (readonly [WebGLUniformName, number])[];

export interface SharedUniformStream {
	buffer: SharedArrayBuffer;
	uniforms: [WebGLUniformName, number][];
}

/**
 * A high-frequency uniform source that bypasses rendering on the producer side. With cross-origin
 * isolation the worker reads values straight from shared memory; otherwise snapshots are posted.
 */
export interface UniformStream<T extends UniformValues = UniformValues> {
	readonly sharedMemory: SharedUniformStream | null;
	set<K extends keyof T & WebGLUniformName>(uniform: K, value: StreamValue<T[K]>): void;
	update(values: Partial<UniformStreamValues<T>>): void;
	/** Calls `listener` with the current snapshot right away and after every change. */
	subscribe(listener: (values: Snapshot) => void): () => void;
}

const isVector = (value: UniformStreamValue): value is ArrayLike<UniformComponent> =>
	Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));

const isComponent = (value: unknown): value is UniformComponent => typeof value === 'number' || typeof value === 'boolean';

const toNumbers = (value: UniformComponent | ArrayLike<UniformComponent>): number | number[] =>
	isComponent(value) ? Number(value) : Array.from(value, Number);

function matchesShape(value: UniformStreamValue, length: number): boolean {
	if (length === 0) return isComponent(value);
	if (!isVector(value) || value.length !== length) return false;
	// Index explicitly: sparse arrays have holes that iteration helpers would skip.
	for (let i = 0; i < length; i++) if (!isComponent(value[i])) return false;
	return true;
}

function sameValue(a: Snapshot[WebGLUniformName] | undefined, b: UniformStreamValue): boolean {
	if (isComponent(b)) return Object.is(a, Number(b));
	return Array.isArray(a) && a.length === b.length && a.every((component, index) => Object.is(component, Number(b[index])));
}

const invalid = (message: string) => new OffscreenWebGLError('invalid-input', message);

function layoutOf(initial: UniformValues): Layout {
	return Object.entries(initial).map(([name, value]) => {
		if (!name.startsWith('u_') || isManagedUniform(name)) throw invalid(`Cannot stream uniform ${name}`);
		const length = isComponent(value) ? 0 : isVector(value) && value.length > 0 ? value.length : -1;
		if (length < 0 || !matchesShape(value, length)) {
			throw invalid(`Uniform ${name} must be a number, a boolean, or a non-empty array of them`);
		}
		return [name as WebGLUniformName, length] as const;
	});
}

const slotCount = (layout: Layout) => layout.reduce((count, [, length]) => count + (length || 1), 0);

function allocateShared(layout: Layout, words: number): { words: Int32Array; memory: SharedUniformStream } | null {
	if (globalThis.crossOriginIsolated !== true || typeof SharedArrayBuffer !== 'function') return null;
	try {
		const buffer = new SharedArrayBuffer((words + 1) * Int32Array.BYTES_PER_ELEMENT);
		return { words: new Int32Array(buffer), memory: { buffer, uniforms: layout.map(([name, length]) => [name, length]) } };
	} catch {
		return null;
	}
}

const snapshotOf = (values: Snapshot): Snapshot =>
	Object.fromEntries(Object.entries(values).map(([name, value]) => [name, Array.isArray(value) ? [...value] : value]));

/**
 * Creates a stream of uniform values. The initial values fix the set of uniforms and their shapes.
 * Throws an `invalid-input` error for undeclared uniforms or shape changes (programmer errors).
 */
export function createUniformStream<const T extends UniformValues>(initial: T & NoManagedUniforms): UniformStream<T> {
	const layout = layoutOf(initial);
	const shapes = new Map(layout);
	const data = new Float64Array(slotCount(layout));
	const bits = new Int32Array(data.buffer);
	const shared = allocateShared(layout, bits.length);
	const listeners = new Set<(values: Snapshot) => void>();
	let values: Snapshot = {};

	const publish = () => {
		let offset = 0;
		layout.forEach(([name]) => {
			const value = values[name];
			(Array.isArray(value) ? value : [value]).forEach((component) => (data[offset++] = Number(component)));
		});
		if (shared) {
			// Seqlock: an odd version tells readers a write is in progress.
			Atomics.add(shared.words, 0, 1);
			bits.forEach((word, index) => Atomics.store(shared.words, index + 1, word));
			Atomics.add(shared.words, 0, 1);
		}
		listeners.forEach((listener) => listener(snapshotOf(values)));
	};

	const update = (patch: Partial<UniformStreamValues<T>>) => {
		const entries = Object.entries(patch) as [WebGLUniformName, UniformStreamValue][];
		entries.forEach(([name, value]) => {
			const length = shapes.get(name);
			if (length === undefined) throw invalid(`Uniform ${name} is not declared in this stream`);
			if (!matchesShape(value, length)) throw invalid(`Uniform ${name} must keep its initial scalar or vector shape`);
		});
		const changed = entries.filter(([name, value]) => !sameValue(values[name], value));
		if (!changed.length) return;
		values = {
			...values,
			...Object.fromEntries(changed.map(([name, value]) => [name, toNumbers(value)])),
		};
		publish();
	};

	update(initial as Partial<UniformStreamValues<T>>);

	return Object.freeze({
		sharedMemory: shared?.memory ?? null,
		set<K extends keyof T & WebGLUniformName>(uniform: K, value: StreamValue<T[K]>) {
			update({ [uniform]: value } as unknown as Partial<UniformStreamValues<T>>);
		},
		update,
		subscribe(listener: (values: Snapshot) => void) {
			listeners.add(listener);
			listener(snapshotOf(values));
			return () => void listeners.delete(listener);
		},
	});
}

/** Worker-side reader. Returns only the uniforms that changed since the last complete read. */
export function createUniformStreamReader(stream: SharedUniformStream): () => Snapshot | null {
	const words = new Int32Array(stream.buffer);
	const data = new Float64Array((words.length - 1) / 2);
	const bits = new Int32Array(data.buffer);
	const applied = new Int32Array(bits.length);
	let lastVersion: number | undefined;

	const changedSince = (initial: boolean): Snapshot => {
		const changed: Snapshot = {};
		let offset = 0;
		stream.uniforms.forEach(([name, length]) => {
			const size = length || 1;
			const dirty = initial || bits.subarray(offset * 2, (offset + size) * 2).some((word, i) => word !== applied[offset * 2 + i]);
			if (dirty) changed[name] = length === 0 ? data[offset] : Array.from(data.subarray(offset, offset + length));
			offset += size;
		});
		return changed;
	};

	return () => {
		const version = Atomics.load(words, 0);
		if (version === lastVersion || (version & 1) !== 0) return null;
		for (let i = 0; i < bits.length; i++) bits[i] = Atomics.load(words, i + 1);
		if (Atomics.load(words, 0) !== version) return null;
		const changed = changedSince(lastVersion === undefined);
		lastVersion = version;
		applied.set(bits);
		return Object.keys(changed).length ? changed : null;
	};
}
