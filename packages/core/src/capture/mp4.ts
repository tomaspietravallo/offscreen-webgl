/**
 * A minimal MP4 muxer for one H.264 track: `ftyp`, `moov`, then every sample in a single chunk in
 * `mdat`. Putting `moov` first lets players start before the whole file is read.
 */
import { ascii, byteLength, uint, type Bytes } from './bytes';
import type { EncodedVideo } from './encoder';

const MOVIE_TIMESCALE = 1000;
/** WebCodecs timestamps are in microseconds, so the media timescale keeps them exact. */
const MEDIA_TIMESCALE = 1_000_000;
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map((value) => uint(value, 4));

const box = (type: string, ...children: Bytes[]): Bytes => {
	const body = children.flat();
	return [uint(8 + byteLength(body), 4), ascii(type), ...body];
};
const fullBox = (type: string, version: number, flags: number, ...children: Bytes[]) =>
	box(type, [uint(version, 1), uint(flags, 3)], ...children);
const zeros = (size: number) => new Uint8Array(size);
const u32s = (values: number[]) => values.map((value) => uint(value, 4));

/** Consecutive equal durations collapse into one `stts` entry. */
const timeToSample = (durations: number[]) => {
	const runs: [number, number][] = [];
	durations.forEach((duration) => {
		const last = runs[runs.length - 1];
		if (last?.[1] === duration) last[0]++;
		else runs.push([1, duration]);
	});
	return fullBox('stts', 0, 0, [uint(runs.length, 4), ...u32s(runs.flat())]);
};

const sampleEntry = (video: EncodedVideo, description: Uint8Array) =>
	box(
		video.codec.slice(0, 4),
		[zeros(6), uint(1, 2), zeros(16), uint(video.width, 2), uint(video.height, 2)],
		[uint(0x480000, 4), uint(0x480000, 4), zeros(4), uint(1, 2), zeros(32), uint(0x18, 2), uint(0xffff, 2)],
		box('avcC', [description])
	);

const moov = (video: EncodedVideo, description: Uint8Array, chunkOffset: number): Bytes => {
	const { samples, width, height, duration } = video;
	const durations = samples.map((sample, i) => Math.max(1, (samples[i + 1]?.timestamp ?? duration) - sample.timestamp));
	const movieDuration = Math.round(duration / (MEDIA_TIMESCALE / MOVIE_TIMESCALE));
	const keys = samples.flatMap((sample, i) => (sample.key ? [i + 1] : []));

	return box(
		'moov',
		fullBox('mvhd', 0, 0, u32s([0, 0, MOVIE_TIMESCALE, movieDuration, 0x10000]), [uint(0x100, 2), zeros(10)], MATRIX, [
			zeros(24),
			uint(2, 4),
		]),
		box(
			'trak',
			fullBox('tkhd', 0, 3, u32s([0, 0, 1, 0, movieDuration]), [zeros(16)], MATRIX, u32s([width * 0x10000, height * 0x10000])),
			box(
				'mdia',
				fullBox('mdhd', 0, 0, u32s([0, 0, MEDIA_TIMESCALE, duration]), [uint(0x55c4, 2), zeros(2)]),
				fullBox('hdlr', 0, 0, [zeros(4), ascii('vide'), zeros(12), ascii('VideoHandler'), zeros(1)]),
				box(
					'minf',
					fullBox('vmhd', 0, 1, [zeros(8)]),
					box('dinf', fullBox('dref', 0, 0, [uint(1, 4)], fullBox('url ', 0, 1))),
					box(
						'stbl',
						fullBox('stsd', 0, 0, [uint(1, 4)], sampleEntry(video, description)),
						timeToSample(durations),
						fullBox('stss', 0, 0, u32s([keys.length, ...keys])),
						fullBox('stsc', 0, 0, u32s([1, 1, samples.length, 1])),
						fullBox('stsz', 0, 0, u32s([0, samples.length, ...samples.map((sample) => sample.data.byteLength)])),
						fullBox('stco', 0, 0, u32s([1, chunkOffset]))
					)
				)
			)
		)
	);
};

/** `description` is the encoder's `avcC` record. */
export function muxMP4(video: EncodedVideo, description: Uint8Array): Blob {
	const ftyp = box('ftyp', [ascii('isom'), uint(0x200, 4), ascii('isomiso2avc1mp41')]);
	// The chunk offset has a fixed width, so measuring `moov` with a placeholder gives its final size.
	const offset = byteLength(ftyp) + byteLength(moov(video, description, 0)) + 8;
	const data = video.samples.map((sample) => sample.data);
	const mdat = [uint(8 + byteLength(data), 4), ascii('mdat'), ...data];
	return new Blob([...ftyp, ...moov(video, description, offset), ...mdat] as BlobPart[], { type: 'video/mp4' });
}
