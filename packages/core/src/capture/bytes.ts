/** Byte helpers shared by the muxers. Containers are built as lists of chunks and joined once, by `Blob`. */
export type Bytes = Uint8Array[];

export const byteLength = (parts: Bytes): number => parts.reduce((total, part) => total + part.byteLength, 0);

/** Big-endian unsigned integer of `size` bytes (exact up to 2^53). */
export const uint = (value: number, size: number): Uint8Array => {
	const bytes = new Uint8Array(size);
	for (let i = size - 1; i >= 0; i--, value = Math.floor(value / 256)) bytes[i] = value % 256;
	return bytes;
};

export const ascii = (text: string): Uint8Array => new TextEncoder().encode(text);

export const float64 = (value: number): Uint8Array => {
	const bytes = new Uint8Array(8);
	new DataView(bytes.buffer).setFloat64(0, value);
	return bytes;
};
