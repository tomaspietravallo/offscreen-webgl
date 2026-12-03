import { createSignal, onCleanup, Show } from 'solid-js';
import { render } from '@solidjs/web';
import { createUniformStream, OffscreenWebGL } from '@offscreen-webgl/solid';
import { blue, error, initialColor, ready, red, uniforms } from './shaders';

function App() {
	const [shader, setShader] = createSignal<string | string[][]>(red);
	const [url, setURL] = createSignal<string[][]>();
	const [visible, setVisible] = createSignal(true);
	const stream = createUniformStream(initialColor);
	const listeners = new AbortController();
	const { signal } = listeners;
	document.addEventListener('copy', () => stream.set('u_color', [1, 1, 0]), { signal });
	document.addEventListener('cut', () => setShader([[blue]]), { signal });
	document.addEventListener('paste', () => setURL([['/green.glsl']]), { signal });
	document.addEventListener(
		'keydown',
		() => {
			setURL(undefined);
			setShader('invalid shader');
		},
		{ signal }
	);
	document.addEventListener('keyup', () => setVisible(false), { signal });
	onCleanup(() => listeners.abort());
	return (
		<Show when={visible()}>
			<OffscreenWebGL
				fragmentShader={shader()}
				fragmentShaderURL={url()}
				uniforms={uniforms}
				uniformStream={stream}
				onReady={ready}
				onError={error}
			/>
		</Show>
	);
}

render(() => <App />, document.getElementById('root')!);
