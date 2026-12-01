// @offscreen-webgl/core/capture: snapshots and WebM/MP4 recordings of an element or session.
// Nothing here is imported by the core entry, and the encoder and muxers load on first use.
import { controllerOf } from '../element/element';
import type { OffscreenWebGLElement } from '../element/element';
import { OffscreenWebGLError } from '../errors';
import { err, isErr, type Result } from '../fx/result';
import type { Session } from '../runtime';
import { parseRecordOptions, parseSnapshotOptions, type RecordOptions, type RecordProgress, type SnapshotOptions } from './options';

export type { RecordFormat, RecordMode, RecordOptions, RecordProgress, SnapshotOptions, SnapshotType } from './options';

export type CaptureTarget = OffscreenWebGLElement | Session;

type Captured = Promise<Result<Blob, OffscreenWebGLError>>;

// Used when the engine runs on this thread; the worker loads its own copy.
const load = () => import('./capture');

const isSession = (target: unknown): target is Session =>
	!!target && typeof (target as Session).subscribe === 'function' && typeof (target as Session).id === 'string';

/** Runs `use` with the target's session. Element recordings also abort when the element disconnects. */
const withSession = (target: CaptureTarget, use: (session: Session, signal: AbortSignal | undefined) => Captured): Captured => {
	if (isSession(target)) return use(target, undefined);
	const controller = controllerOf(target);
	if (!controller)
		return Promise.resolve(err(new OffscreenWebGLError('invalid-input', 'Expected an <offscreen-webgl> element or a session')));
	return controller.withSession(use);
};

/** A throwing progress callback must not break the recording or the worker's reply loop. */
const guard = (onProgress: (progress: RecordProgress) => void) => (progress: RecordProgress) => {
	try {
		onProgress(progress);
	} catch (cause) {
		console.error('[OffscreenWebGL]', cause);
	}
};

/** Aborts when any of `signals` does. */
const anySignal = (signals: (AbortSignal | undefined)[]): AbortSignal => {
	const controller = new AbortController();
	signals.forEach((signal) => {
		if (signal?.aborted) controller.abort();
		else signal?.addEventListener('abort', () => controller.abort(), { once: true });
	});
	return controller.signal;
};

/** The current frame as a PNG (default), WebP or JPEG image. */
export function snapshot(target: CaptureTarget, options?: SnapshotOptions): Captured {
	const parsed = parseSnapshotOptions(options);
	if (isErr(parsed)) return Promise.resolve(parsed);
	return withSession(target, (session) => session.snapshot(parsed.value, load));
}

/** Encodes the output into a WebM or MP4 file with WebCodecs, wherever the renderer runs. */
export function record(target: CaptureTarget, options: RecordOptions): Captured {
	const parsed = parseRecordOptions(options);
	if (isErr(parsed)) return Promise.resolve(parsed);
	const { signal, onProgress } = options;
	if (signal?.aborted) return Promise.resolve(err(new OffscreenWebGLError('aborted', 'Recording was aborted')));
	return withSession(target, (session, disconnected) =>
		session.record(parsed.value, { signal: anySignal([signal, disconnected]), onProgress: onProgress && guard(onProgress) }, load)
	);
}
