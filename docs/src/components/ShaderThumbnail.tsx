import { useEffect, useState } from 'react';
import { OffscreenWebGL } from '../../../packages/react/src';

export default function ShaderThumbnail({ source }: { source: string }) {
	const [hydrated, setHydrated] = useState(false);
	const [failed, setFailed] = useState(false);

	// The header can register the custom element before Astro hydrates this thumbnail.
	// Mount it after hydration so the first connection has the thumbnail's shader.
	useEffect(() => setHydrated(true), []);
	if (!hydrated) return <span className="shader-thumbnail-placeholder" aria-hidden="true" />;

	return failed ? (
		<span className="shader-thumbnail-fallback">Preview unavailable</span>
	) : (
		<OffscreenWebGL fragmentShader={source} refreshRate={30} onError={() => setFailed(true)} />
	);
}
