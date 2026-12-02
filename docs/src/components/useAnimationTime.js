import { useEffect, useState } from 'react';
import { createUniformStream } from '../../../packages/react/src';

export function useAnimationTime(refreshRate) {
	const [stream] = useState(() => createUniformStream({ u_time: 0 }));
	useEffect(() => {
		const start = performance.now();
		const timer = setInterval(() => stream.set('u_time', (performance.now() - start) / 5000), 1000 / refreshRate);
		return () => clearInterval(timer);
	}, [refreshRate, stream]);
	return stream;
}
