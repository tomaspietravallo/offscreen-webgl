/**
 * Snapshots and recordings of a session's output canvas. Runs wherever the engine runs, so in worker
 * mode frames are encoded in the worker and only the finished `Blob` crosses back.
 */
import { OffscreenWebGLError } from '../errors';
import { err, fromPromise, isErr, ok, type Result } from '../fx/result';
import { openVideoSink, type EncodedVideo, type FrameSource, type VideoSink } from './encoder';
import { muxMP4 } from './mp4';
import { defaultCodec, type RecordProgress, type RecordSettings, type SnapshotOptions } from './options';
import { muxWebM } from './webm';

type Captured = Result<Blob, OffscreenWebGLError>;

export interface RecordHooks {
	signal?: AbortSignal;
	onProgress?: (progress: RecordProgress) => void;
}

/** What an offline recording needs from the renderer. */
export interface FrameStepper {
	renderFrame(frame: number, timeElapsed: number): Promise<Result<void, OffscreenWebGLError>>;
}

const KEYFRAME_INTERVAL_MS = 2000;

const aborted = () => err(new OffscreenWebGLError('aborted', 'Recording was aborted'));

export async function snapshot(source: FrameSource, { type = 'image/png', quality }: SnapshotOptions): Promise<Captured> {
	if (typeof OffscreenCanvas === 'undefined') return err(new OffscreenWebGLError('unsupported', 'Snapshots require OffscreenCanvas'));
	if (!source.width || !source.height) return err(new OffscreenWebGLError('invalid-state', 'Nothing has been rendered yet'));
	const copy = new OffscreenCanvas(source.width, source.height);
	const context = copy.getContext('2d');
	if (!context) return err(new OffscreenWebGLError('unsupported', '2D canvas rendering is not supported'));
	context.drawImage(source, 0, 0);
	const blob = await fromPromise(copy.convertToBlob({ type, quality }), OffscreenWebGLError.as('encode'));
	// Browsers fall back to PNG for types they cannot encode.
	if (!isErr(blob) && blob.value.type !== type) return err(new OffscreenWebGLError('unsupported', `Encoding ${type} is not supported`));
	return blob;
}

const open = (settings: RecordSettings, source: FrameSource) =>
	openVideoSink({
		codec: settings.codec ?? defaultCodec(settings.format, source.width, source.height),
		width: source.width,
		height: source.height,
		fps: settings.fps,
		bitrate: settings.bitrate,
	});

const mux = (video: EncodedVideo): Result<Blob, OffscreenWebGLError> => {
	if (!video.samples.length) return err(new OffscreenWebGLError('encode', 'The encoder produced no frames'));
	if (!video.codec.startsWith('avc')) return ok(muxWebM(video));
	if (!video.description) return err(new OffscreenWebGLError('encode', 'The encoder produced no decoder configuration'));
	return ok(muxMP4(video, video.description));
};

const finish = async (sink: VideoSink, duration: number) => {
	const video = await sink.finish(duration);
	return isErr(video) ? video : mux(video.value);
};

/** Renders `duration` at exactly `1000 / fps` ms per frame. `output` receives each painted frame. */
export async function recordOffline(
	renderer: FrameStepper,
	output: FrameSource,
	settings: RecordSettings,
	hooks: RecordHooks
): Promise<Captured> {
	const { duration, fps } = settings;
	const total = Math.max(1, Math.round((duration * fps) / 1000));
	const keyEvery = Math.max(1, Math.round((KEYFRAME_INTERVAL_MS * fps) / 1000));
	let sink: VideoSink | null = null;
	try {
		for (let i = 0; i < total; i++) {
			if (hooks.signal?.aborted) return aborted();
			const painted = await renderer.renderFrame(i + 1, (i * 1000) / fps);
			if (isErr(painted)) return painted;
			if (!sink) {
				const opened = await open(settings, output);
				if (isErr(opened)) return opened;
				sink = opened.value;
			}
			const added = sink.add(output, Math.round((i * 1_000_000) / fps), i % keyEvery === 0);
			if (isErr(added)) return added;
			await sink.drain();
			hooks.onProgress?.({ frame: i + 1, total });
		}
		return await finish(sink!, Math.round((total * 1_000_000) / fps));
	} finally {
		sink?.close();
	}
}

/**
 * Encodes frames as they are presented for `duration` ms of wall time, at most `fps` per second.
 * `subscribe` registers a listener called with the output canvas after every present.
 */
export async function recordRealtime(
	output: FrameSource,
	subscribe: (listener: (output: FrameSource) => void) => () => void,
	settings: RecordSettings,
	hooks: RecordHooks
): Promise<Captured> {
	const { duration, fps } = settings;
	const opened = await open(settings, output);
	if (isErr(opened)) return opened;
	const sink = opened.value;
	const total = Math.max(1, Math.round((duration * fps) / 1000));
	const interval = 1_000_000 / fps;
	const start = performance.now();
	let failure: Result<never, OffscreenWebGLError> | null = null;
	let last = -Infinity;
	let lastKey = -Infinity;

	const capture = (source: FrameSource) => {
		const timestamp = last < 0 ? 0 : Math.round((performance.now() - start) * 1000);
		if (failure || timestamp >= duration * 1000 || timestamp - last < interval * 0.9) return;
		const key = timestamp - lastKey >= KEYFRAME_INTERVAL_MS * 1000;
		const added = sink.add(source, timestamp, key);
		if (isErr(added)) return void (failure = added);
		last = timestamp;
		if (key) lastKey = timestamp;
		hooks.onProgress?.({ frame: Math.min(total, Math.floor(timestamp / interval) + 1), total });
	};

	// The frame on screen when recording starts is the first one.
	capture(output);
	const unsubscribe = subscribe(capture);
	const completed = await new Promise<boolean>((resolve) => {
		if (hooks.signal?.aborted) return resolve(false);
		const timer = setTimeout(() => resolve(true), duration);
		hooks.signal?.addEventListener('abort', () => (clearTimeout(timer), resolve(false)), { once: true });
	});
	unsubscribe();
	try {
		if (!completed) return aborted();
		if (failure) return failure;
		return await finish(sink, Math.round(duration * 1000));
	} finally {
		sink.close();
	}
}
