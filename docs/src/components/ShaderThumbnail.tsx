import { useState } from 'react';
import { OffscreenWebGL } from '../../../packages/react/src';

export default function ShaderThumbnail({ source }: { source: string }) {
	const [failed, setFailed] = useState(false);

	return failed ? (
		<span className="shader-thumbnail-fallback">Preview unavailable</span>
	) : (
		<OffscreenWebGL fragmentShader={source} refreshRate={30} onError={() => setFailed(true)} />
	);
}
