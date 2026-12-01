/** A minimal WebM (Matroska/EBML) muxer for one VP8 or VP9 track, written once every frame is encoded. */
import { ascii, byteLength, float64, uint, type Bytes } from './bytes';
import type { EncodedVideo } from './encoder';

const ID = {
	EBML: 0x1a45dfa3,
	EBMLVersion: 0x4286,
	EBMLReadVersion: 0x42f7,
	EBMLMaxIDLength: 0x42f2,
	EBMLMaxSizeLength: 0x42f3,
	DocType: 0x4282,
	DocTypeVersion: 0x4287,
	DocTypeReadVersion: 0x4285,
	Segment: 0x18538067,
	Info: 0x1549a966,
	TimestampScale: 0x2ad7b1,
	Duration: 0x4489,
	MuxingApp: 0x4d80,
	WritingApp: 0x5741,
	Tracks: 0x1654ae6b,
	TrackEntry: 0xae,
	TrackNumber: 0xd7,
	TrackUID: 0x73c5,
	TrackType: 0x83,
	CodecID: 0x86,
	Video: 0xe0,
	PixelWidth: 0xb0,
	PixelHeight: 0xba,
	Cluster: 0x1f43b675,
	Timestamp: 0xe7,
	SimpleBlock: 0xa3,
} as const;

const APP = 'offscreen-webgl';
/** Block timestamps are 16-bit offsets from their cluster's timestamp. */
const MAX_CLUSTER_SPAN_MS = 30_000;

const idBytes = (id: number) => uint(id, Math.ceil(Math.log2(id + 1) / 8));
/** Every size is written as an 8-byte vint: valid EBML and simpler than picking the shortest form. */
const sizeBytes = (size: number) => {
	const bytes = uint(size, 8);
	bytes[0] = 0x01;
	return bytes;
};

const element = (id: number, ...children: Bytes[]): Bytes => {
	const body = children.flat();
	return [idBytes(id), sizeBytes(byteLength(body)), ...body];
};
const unsigned = (id: number, value: number) => element(id, [uint(value, Math.max(1, Math.ceil(Math.log2(value + 1) / 8)))]);
const text = (id: number, value: string) => element(id, [ascii(value)]);

const simpleBlock = (relative: number, key: boolean, data: Uint8Array) => {
	const header = new Uint8Array(4);
	header[0] = 0x81; // track number 1 as a 1-byte vint
	new DataView(header.buffer).setInt16(1, relative);
	header[3] = key ? 0x80 : 0;
	return element(ID.SimpleBlock, [header, data]);
};

const clusters = (video: EncodedVideo): Bytes[] => {
	const result: Bytes[] = [];
	let start = 0;
	let blocks: Bytes[] = [];
	const close = () => blocks.length && result.push(element(ID.Cluster, unsigned(ID.Timestamp, start), ...blocks));
	video.samples.forEach(({ data, timestamp, key }) => {
		const ms = Math.round(timestamp / 1000);
		if (!blocks.length || key || ms - start > MAX_CLUSTER_SPAN_MS) {
			close();
			start = ms;
			blocks = [];
		}
		blocks.push(simpleBlock(ms - start, key, data));
	});
	close();
	return result;
};

export function muxWebM(video: EncodedVideo): Blob {
	const header = element(
		ID.EBML,
		unsigned(ID.EBMLVersion, 1),
		unsigned(ID.EBMLReadVersion, 1),
		unsigned(ID.EBMLMaxIDLength, 4),
		unsigned(ID.EBMLMaxSizeLength, 8),
		text(ID.DocType, 'webm'),
		unsigned(ID.DocTypeVersion, 4),
		unsigned(ID.DocTypeReadVersion, 2)
	);
	const info = element(
		ID.Info,
		unsigned(ID.TimestampScale, 1_000_000),
		element(ID.Duration, [float64(video.duration / 1000)]),
		text(ID.MuxingApp, APP),
		text(ID.WritingApp, APP)
	);
	const tracks = element(
		ID.Tracks,
		element(
			ID.TrackEntry,
			unsigned(ID.TrackNumber, 1),
			unsigned(ID.TrackUID, 1),
			unsigned(ID.TrackType, 1),
			text(ID.CodecID, video.codec.startsWith('vp8') ? 'V_VP8' : 'V_VP9'),
			element(ID.Video, unsigned(ID.PixelWidth, video.width), unsigned(ID.PixelHeight, video.height))
		)
	);
	return new Blob([...header, ...element(ID.Segment, info, tracks, ...clusters(video))] as BlobPart[], { type: 'video/webm' });
}
