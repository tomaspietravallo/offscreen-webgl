import { OffscreenWebGLError } from '../errors';
import { createScope, type Scope } from '../fx/scope';
import { isErr } from '../fx/result';
import type { Session } from '../runtime';
import type { TextureSource, Textures } from './config';

export function watchTextures(session: Session, parent: Scope, rate: () => number, report: (error: OffscreenWebGLError) => void) {
	const active = new Map<string, { source: TextureSource; scope: Scope }>();
	let paused = false;
	let previousInputs: Textures | undefined;
	const reset = () => {
		previousInputs = undefined;
		active.forEach(({ scope }) => scope.close());
		active.clear();
	};
	parent.add(reset);

	async function start(name: string, source: TextureSource, scope: Scope) {
		const fail = (cause: unknown) => {
			if (!scope.closed) report(OffscreenWebGLError.from(cause));
		};
		async function send(media: HTMLVideoElement | HTMLImageElement | ImageBitmap) {
			// Only transfer library-owned handles. The renderer closes its copy after upload.
			const frame =
				media instanceof HTMLVideoElement && typeof VideoFrame !== 'undefined'
					? new VideoFrame(media)
					: await createImageBitmap(media);
			try {
				if (scope.closed) return;
				const result = await session.setTexture(name, frame);
				if (isErr(result)) throw result.error;
			} finally {
				frame.close();
			}
		}
		if (typeof source === 'string' || source instanceof HTMLImageElement) {
			const image = typeof source === 'string' ? new Image() : source;
			if (typeof source === 'string') {
				image.crossOrigin = 'anonymous';
				image.src = source;
			}
			await image.decode();
			if (!scope.closed) await send(image);
			return;
		}
		if (source instanceof ImageBitmap) return send(source);
		const video = source instanceof HTMLVideoElement ? source : document.createElement('video');
		if (!(source instanceof HTMLVideoElement)) {
			video.muted = true;
			video.playsInline = true;
			video.srcObject = source;
			scope.add(() => {
				video.pause();
				video.srcObject = null;
			});
			await video.play();
		}
		if (scope.closed) return;
		const callbacks = typeof video.requestVideoFrameCallback === 'function';
		let id = 0,
			last = -Infinity,
			previous = -1;
		const schedule = () => {
			if (!scope.closed) id = callbacks ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
		};
		// Re-arm only after acknowledgement so slow uploads never queue stale frames.
		const tick = (now: number) => {
			if (paused || video.readyState < 2 || now - last + 1 < 1000 / rate() || (!callbacks && video.currentTime === previous))
				return schedule();
			previous = video.currentTime;
			last = now;
			void send(video).then(schedule, fail);
		};
		scope.add(() => (callbacks ? video.cancelVideoFrameCallback(id) : cancelAnimationFrame(id)));
		tick(performance.now());
	}

	return {
		reset,
		setPaused(value: boolean) {
			paused = value;
		},
		sync(inputs: Textures) {
			if (inputs === previousInputs) return;
			previousInputs = inputs;
			for (const [name, { source, scope }] of Array.from(active)) {
				if (inputs[name] === source) continue;
				scope.close();
				active.delete(name);
				if (!inputs[name])
					void session.setTexture(name, null).then((result) => {
						if (!parent.closed && isErr(result)) report(result.error);
					});
			}
			for (const [name, source] of Object.entries(inputs)) {
				if (source == null || active.has(name)) continue;
				const scope = createScope();
				active.set(name, { source, scope });
				void start(name, source, scope).catch((cause) => {
					if (!scope.closed) report(OffscreenWebGLError.from(cause));
				});
			}
		},
	};
}
