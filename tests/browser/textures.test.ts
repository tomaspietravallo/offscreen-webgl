import { it, expect, vi } from 'vitest';
import { watchTextures } from '../../packages/core/src/element/textures';
import { createScope } from '../../packages/core/src/fx/scope';
import { unit } from '../../packages/core/src/fx/result';
import type { Session } from '../../packages/core/src/runtime';

it('waits for upload acknowledgement before capturing again and cancels on disconnect', async () => {
	const scope = createScope();
	const video = document.createElement('video');
	Object.defineProperty(video, 'readyState', { value: 2 });
	const request = vi.spyOn(video, 'requestVideoFrameCallback').mockReturnValue(42);
	const cancel = vi.spyOn(video, 'cancelVideoFrameCallback').mockImplementation(() => {});
	const close = vi.fn();
	vi.stubGlobal(
		'VideoFrame',
		class {
			close = close;
		}
	);
	try {
		let finish!: () => void;
		const pending = new Promise<typeof unit>((resolve) => {
			finish = () => resolve(unit);
		});
		const setTexture = vi.fn(() => pending);
		const watcher = watchTextures(
			{ setTexture } as unknown as Session,
			scope,
			() => 30,
			(err) => {
				throw err;
			}
		);
		watcher.sync({ camera: video });
		watcher.sync({ camera: video });
		expect(setTexture).toHaveBeenCalledTimes(1);
		expect(request).not.toHaveBeenCalled();
		finish();
		await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
		expect(close).toHaveBeenCalledOnce();
		watcher.setPaused(true);
		request.mock.calls[0][0](performance.now() + 100, {} as VideoFrameCallbackMetadata);
		expect(setTexture).toHaveBeenCalledTimes(1);
		scope.close();
		expect(cancel).toHaveBeenCalledWith(42);
	} finally {
		scope.close();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	}
});
