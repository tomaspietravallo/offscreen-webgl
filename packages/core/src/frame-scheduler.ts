/**
 * Runs many periodic tasks off a single animation-frame loop. Each scheduler owns its loop, so the
 * main thread runtime and the worker host can each have one without sharing module state.
 */

const FRAME_TOLERANCE_MS = 2;

export interface FrameTask {
	/** Milliseconds between runs. Can be changed while the task is running. */
	interval: number;
	cancel(): void;
}

export interface FrameScheduler {
	schedule(interval: number, run: (now: number) => void): FrameTask;
}

export interface FrameClock {
	now(): number;
	/** Requests a callback with a timestamp, on the next frame or, without rAF, after `delay()` ms. */
	request(callback: (now: number) => void, delay: () => number): void;
}

const defaultClock = (): FrameClock => ({
	now: () => performance.now(),
	request: (callback, delay) => {
		if (typeof requestAnimationFrame === 'function') requestAnimationFrame(callback);
		else setTimeout(() => callback(performance.now()), Math.max(0, delay()));
	},
});

interface ScheduledTask extends FrameTask {
	last: number;
	readonly run: (now: number) => void;
}

const isDue = (task: ScheduledTask, now: number) => now - task.last >= task.interval - FRAME_TOLERANCE_MS;

const nextDelay = (tasks: Iterable<ScheduledTask>, now: number) =>
	Array.from(tasks).reduce((delay, task) => Math.min(delay, task.last + task.interval - now), Infinity);

export function createFrameScheduler(clock: FrameClock = defaultClock()): FrameScheduler {
	const tasks = new Set<ScheduledTask>();
	let pending = false;

	const requestFrame = () => {
		if (pending || !tasks.size) return;
		pending = true;
		// The delay is only computed by the timer fallback; rAF ignores it.
		clock.request(tick, () => nextDelay(tasks, clock.now()));
	};

	const tick = (now: number) => {
		pending = false;
		Array.from(tasks).forEach((task) => {
			if (!tasks.has(task) || !isDue(task, now)) return;
			task.last += task.interval;
			// Do not try to catch up after long stalls (e.g. a background tab): resync instead.
			if (now - task.last > task.interval) task.last = now;
			task.run(now);
		});
		requestFrame();
	};

	return {
		schedule(interval, run) {
			const task: ScheduledTask = {
				interval,
				last: clock.now(),
				run,
				cancel: () => void tasks.delete(task),
			};
			tasks.add(task);
			requestFrame();
			return task;
		},
	};
}
