/** Public capture options, their validation, and the default codec per container. */
import { OffscreenWebGLError } from '../errors';
import { err, ok, type Result } from '../fx/result';

export type SnapshotType = 'image/png' | 'image/webp' | 'image/jpeg';

export interface SnapshotOptions {
	/** Defaults to `image/png`. */
	type?: SnapshotType;
	/** 0 to 1, for `image/webp` and `image/jpeg`. */
	quality?: number;
}

export type RecordFormat = 'webm' | 'mp4';
export type RecordMode = 'offline' | 'realtime';

export interface RecordProgress {
	frame: number;
	total: number;
}

export interface RecordOptions {
	/** Length of the recording in milliseconds. */
	duration: number;
	/** Defaults to 60. */
	fps?: number;
	/** Defaults to `webm` (VP9). `mp4` uses H.264. */
	format?: RecordFormat;
	/**
	 * `offline` (default) steps the clock by exactly `1000 / fps` ms per frame, so loops come out exact
	 * regardless of machine speed. `realtime` encodes frames as they are presented.
	 */
	mode?: RecordMode;
	/** A WebCodecs codec string. Defaults to VP9 for `webm` and H.264 for `mp4`, at a level that fits the size. */
	codec?: string;
	/** Bits per second. Defaults to the encoder's choice. */
	bitrate?: number;
	/** Aborting resolves the recording to an `aborted` error. */
	signal?: AbortSignal;
	onProgress?: (progress: RecordProgress) => void;
}

/** The validated, cloneable part of `RecordOptions` that travels to the engine. */
export interface RecordSettings {
	duration: number;
	fps: number;
	format: RecordFormat;
	mode: RecordMode;
	codec: string | null;
	bitrate: number | null;
}

const SNAPSHOT_TYPES: readonly string[] = ['image/png', 'image/webp', 'image/jpeg'];
const CODECS: Record<RecordFormat, RegExp> = { webm: /^(vp8|vp09\.)/, mp4: /^avc[13]\./ };

const invalid = (message: string) => err(new OffscreenWebGLError('invalid-input', message));
const isPositive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

export function parseSnapshotOptions({ type = 'image/png', quality }: SnapshotOptions = {}): Result<SnapshotOptions, OffscreenWebGLError> {
	if (!SNAPSHOT_TYPES.includes(type)) return invalid(`Unsupported snapshot type: ${String(type)}`);
	if (quality !== undefined && !(quality >= 0 && quality <= 1)) return invalid('Snapshot quality must be between 0 and 1');
	return ok(quality === undefined ? { type } : { type, quality });
}

export function parseRecordOptions(options: RecordOptions): Result<RecordSettings, OffscreenWebGLError> {
	const { duration, fps = 60, format = 'webm', mode = 'offline', codec, bitrate } = options ?? {};
	if (!isPositive(duration)) return invalid('Recording duration must be a positive number of milliseconds');
	if (!isPositive(fps)) return invalid('Recording fps must be greater than 0');
	if (!(format in CODECS)) return invalid(`Unsupported recording format: ${String(format)}`);
	if (mode !== 'offline' && mode !== 'realtime') return invalid(`Unsupported recording mode: ${String(mode)}`);
	if (codec !== undefined && !CODECS[format].test(codec)) return invalid(`Codec ${codec} cannot be stored in ${format}`);
	if (bitrate !== undefined && !isPositive(bitrate)) return invalid('Recording bitrate must be greater than 0');
	return ok({ duration, fps, format, mode, codec: codec ?? null, bitrate: bitrate ?? null });
}

// Largest frame each level allows: H.264 in macroblocks, VP9 in luma samples.
const AVC_LEVELS: readonly [number, string][] = [
	[3600, '1f'],
	[8192, '28'],
	[22080, '32'],
	[36864, '33'],
	[139264, '3c'],
];
const VP9_LEVELS: readonly [number, string][] = [
	[36864, '10'],
	[122880, '20'],
	[552960, '30'],
	[2228224, '40'],
	[8912896, '50'],
	[35651584, '60'],
];

const levelFor = (levels: readonly [number, string][], size: number) =>
	(levels.find(([max]) => size <= max) ?? levels[levels.length - 1])[1];

export const defaultCodec = (format: RecordFormat, width: number, height: number): string =>
	format === 'mp4'
		? `avc1.4200${levelFor(AVC_LEVELS, Math.ceil(width / 16) * Math.ceil(height / 16))}`
		: `vp09.00.${levelFor(VP9_LEVELS, width * height)}.08`;
