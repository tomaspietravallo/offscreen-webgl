/** Wraps a WebCodecs `VideoEncoder` that encodes canvases at a fixed size and keeps every chunk in memory. */
import { OffscreenWebGLError } from '../errors';
import { err, fromPromise, isErr, ok, tryCatch, unit, type Result } from '../fx/result';

type Encoded<A> = Result<A, OffscreenWebGLError>;

export interface Sample {
	data: Uint8Array;
	/** Microseconds. */
	timestamp: number;
	key: boolean;
}

export interface EncodedVideo {
	codec: string;
	width: number;
	height: number;
	/** Microseconds. */
	duration: number;
	samples: Sample[];
	/** The decoder configuration record (e.g. `avcC`), when the codec has one. */
	description: Uint8Array | null;
}

export type FrameSource = HTMLCanvasElement | OffscreenCanvas;

export interface VideoSink {
	/** Encodes the source's current pixels. Synchronous, so the caller can grab a frame before it changes. */
	add(source: FrameSource, timestamp: number, key: boolean): Encoded<void>;
	/** Resolves once the encoder has caught up enough to accept more frames. */
	drain(): Promise<void>;
	finish(duration: number): Promise<Encoded<EncodedVideo>>;
	close(): void;
}

const MAX_QUEUE = 4;

export const supportsRecording = (): boolean =>
	typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined' && typeof OffscreenCanvas !== 'undefined';

const copyBytes = (source: AllowSharedBufferSource): Uint8Array =>
	ArrayBuffer.isView(source)
		? new Uint8Array(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength))
		: new Uint8Array(source.slice(0));

/** H.264 and 4:2:0 chroma need even dimensions; a source of a different size is scaled to fit. */
const evenSize = (value: number) => Math.max(2, value - (value % 2));

export async function openVideoSink(options: {
	codec: string;
	width: number;
	height: number;
	fps: number;
	bitrate: number | null;
}): Promise<Encoded<VideoSink>> {
	if (!supportsRecording()) return err(new OffscreenWebGLError('unsupported', 'Recording requires WebCodecs and OffscreenCanvas'));
	const { codec, fps, bitrate } = options;
	const width = evenSize(options.width);
	const height = evenSize(options.height);
	const config: VideoEncoderConfig = {
		codec,
		width,
		height,
		framerate: fps,
		...(bitrate ? { bitrate } : {}),
		...(codec.startsWith('avc') ? { avc: { format: 'avc' as const } } : {}),
	};
	const support = await fromPromise(VideoEncoder.isConfigSupported(config), OffscreenWebGLError.as('unsupported'));
	if (isErr(support)) return support;
	if (!support.value.supported)
		return err(new OffscreenWebGLError('unsupported', `Encoding ${codec} at ${width}x${height} is not supported`));

	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d');
	if (!context) return err(new OffscreenWebGLError('unsupported', '2D canvas rendering is not supported'));

	const samples: Sample[] = [];
	let description: Uint8Array | null = null;
	let failure: OffscreenWebGLError | null = null;
	const encoder = tryCatch(
		() =>
			new VideoEncoder({
				output: (chunk, metadata) => {
					const data = new Uint8Array(chunk.byteLength);
					chunk.copyTo(data);
					samples.push({ data, timestamp: chunk.timestamp, key: chunk.type === 'key' });
					if (metadata?.decoderConfig?.description) description ??= copyBytes(metadata.decoderConfig.description);
				},
				error: (cause) => void (failure ??= new OffscreenWebGLError('encode', 'Video encoding failed', cause)),
			}),
		OffscreenWebGLError.as('unsupported')
	);
	if (isErr(encoder)) return encoder;
	const configured = tryCatch(() => encoder.value.configure(config), OffscreenWebGLError.as('unsupported'));
	if (isErr(configured)) return configured;

	const close = () => {
		if (encoder.value.state !== 'closed') encoder.value.close();
	};

	return ok({
		add(source, timestamp, key) {
			if (failure) return err(failure);
			// Same size (up to the even rounding): crop. Anything else: scale.
			const fit = (size: number, target: number) => (evenSize(size) === target ? target : size);
			context.drawImage(source, 0, 0, fit(source.width, width), fit(source.height, height), 0, 0, width, height);
			return tryCatch(() => {
				const frame = new VideoFrame(canvas, { timestamp });
				try {
					encoder.value.encode(frame, { keyFrame: key });
				} finally {
					frame.close();
				}
			}, OffscreenWebGLError.as('encode'));
		},
		async drain() {
			while (encoder.value.encodeQueueSize > MAX_QUEUE && !failure) await new Promise((resolve) => setTimeout(resolve, 0));
		},
		async finish(duration) {
			const flushed = failure ? unit : await fromPromise(encoder.value.flush(), OffscreenWebGLError.as('encode'));
			close();
			if (failure) return err(failure);
			if (isErr(flushed)) return flushed;
			return ok({ codec, width, height, duration, samples, description });
		},
		close,
	});
}
