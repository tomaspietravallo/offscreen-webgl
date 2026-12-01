/**
 * React shim over `<offscreen-webgl>`. All behaviour lives in the custom element; this component only
 * registers it, forwards props as element properties, and maps events onto `onReady` / `onError`.
 * Properties are assigned through a ref, so it works the same on React 17, 18 and 19. A `ref` gives
 * the element itself, for its methods (`snapshot()`, `record()`).
 */
import {
	createElement,
	forwardRef,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
	type CSSProperties,
	type ForwardedRef,
	type ReactElement,
	type Ref,
} from 'react';
// Only the core's public API, imported by package name: the build keeps it external, so the React
// package never bundles its own copy of the core (which would mean a second worker and context).
import {
	DEFAULT_TAG_NAME,
	defineOffscreenWebGL,
	getDefaultRuntime,
	Result,
	type OffscreenWebGLElement,
	type OffscreenWebGLError,
	type RunOnWorkerContextFn,
	type RunOnWorkerContextFnName,
	type Runtime,
	type ShaderUniformProps,
	type UniformRecord,
	type UniformStream,
} from '@offscreen-webgl/core';

export interface OffscreenWebGLProps<V, F, VURL, FURL> {
	vertexShader?: V;
	vertexShaderURL?: VURL;
	fragmentShader?: F;
	fragmentShaderURL?: FURL;
	refreshRate?: number;
	disableResizeObserver?: boolean;
	uniformStream?: UniformStream;
	onError?: (error: OffscreenWebGLError) => void;
	onReady?: () => void;
	pauseWhenHidden?: boolean;
	/** Development only: show an overlay with frame rate, paint time, mode, size and status. */
	stats?: boolean;
	/** Render with a specific runtime, e.g. `createRuntime({ mode: 'main-thread' })`. Read on mount. */
	runtime?: Runtime;

	[key: RunOnWorkerContextFnName]: RunOnWorkerContextFn;
}

const FILL: CSSProperties = { display: 'block', width: '100%', height: '100%' };

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Splits `u_*` uniforms (copied, so later mutation of a prop array is detected) and `f_*` functions. */
function splitProps(rest: Record<string, unknown>) {
	const uniforms: UniformRecord = {};
	const functions: Record<string, RunOnWorkerContextFn> = {};
	for (const key in rest) {
		const value = rest[key];
		if (key.startsWith('u_'))
			uniforms[key as keyof UniformRecord] = Array.isArray(value) ? Array.from(value as number[]) : (value as number);
		else if (key.startsWith('f_')) functions[key] = value as RunOnWorkerContextFn;
	}
	return { uniforms, functions };
}

function OffscreenWebGLImpl(
	props: OffscreenWebGLProps<string, string | string[][], string | undefined, string | string[][] | undefined>,
	forwarded: ForwardedRef<OffscreenWebGLElement>
) {
	const {
		vertexShader,
		vertexShaderURL,
		fragmentShader,
		fragmentShaderURL,
		refreshRate,
		disableResizeObserver,
		uniformStream,
		onError,
		onReady,
		pauseWhenHidden,
		stats,
		runtime,
		...rest
	} = props;

	const ref = useRef<OffscreenWebGLElement>(null);
	useImperativeHandle(forwarded, () => ref.current!, []);
	const callbacks = useRef({ onError, onReady });
	// Keep the latest callbacks for the element's event listeners without re-subscribing.
	useIsomorphicLayoutEffect(() => {
		callbacks.current = { onError, onReady };
	});

	// Start the worker during the first render rather than after commit.
	useState(() => {
		if (typeof window !== 'undefined') (runtime ?? getDefaultRuntime()).prewarm();
	});

	useIsomorphicLayoutEffect(() => {
		const defined = defineOffscreenWebGL();
		if (Result.isErr(defined)) {
			callbacks.current.onError?.(defined.error);
			return;
		}
		const element = ref.current!;
		const handleReady = () => callbacks.current.onReady?.();
		const handleError = (event: CustomEvent<OffscreenWebGLError>) => {
			const handler = callbacks.current.onError;
			if (!handler) return;
			event.preventDefault();
			handler(event.detail);
		};
		element.addEventListener('ready', handleReady);
		element.addEventListener('error', handleError);
		return () => {
			element.removeEventListener('ready', handleReady);
			element.removeEventListener('error', handleError);
		};
	}, []);

	// Runs after every render; the element diffs values, so unchanged props never reach the renderer.
	useIsomorphicLayoutEffect(() => {
		const element = ref.current!;
		element.runtime = runtime ?? null;
		element.configure({
			vertexShader,
			vertexShaderURL,
			fragmentShader,
			fragmentShaderURL,
			refreshRate,
			disableResizeObserver,
			pauseWhenHidden,
			stats,
			uniformStream,
			...splitProps(rest),
		});
	});

	return createElement(DEFAULT_TAG_NAME, { ref, style: FILL }, createElement('canvas', { style: FILL }));
}

/** `forwardRef` erases generics, so the shader-aware signature is restored here. */
export const OffscreenWebGL = forwardRef(OffscreenWebGLImpl) as unknown as <
	const V extends string = '',
	const F extends string | string[][] = '',
	const VURL extends string | undefined = undefined,
	const FURL extends string | string[][] | undefined = undefined,
>(
	props: OffscreenWebGLProps<V, F, VURL, FURL> &
		ShaderUniformProps<NoInfer<V>, NoInfer<F>, NoInfer<VURL>, NoInfer<FURL>> & { ref?: Ref<OffscreenWebGLElement> }
) => ReactElement;
