/**
 * Angular shim over `<offscreen-webgl>`. All behaviour lives in the custom element; this component only
 * registers it, forwards inputs as element properties, and maps events onto `ready` / `error`.
 */
import {
	afterRenderEffect,
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	ElementRef,
	inject,
	input,
	type InputSignal,
	output,
	type OnInit,
} from '@angular/core';
import {
	DEFAULT_TAG_NAME,
	defineOffscreenWebGL,
	getDefaultRuntime,
	Result,
	type OffscreenWebGLElement,
	type OffscreenWebGLError,
	type Runtime,
	type ShaderUniformProps,
	type UniformRecord,
	type UniformValue,
	type Textures,
	type UniformStream,
	type WebGLUniformName,
} from '@offscreen-webgl/core';
// Re-exported from @offscreen-webgl/core so Angular users only need one import path.
export {
	createRuntime,
	createUniformStream,
	OffscreenWebGLError,
	type OffscreenWebGLErrorKind,
	type Runtime,
	type RuntimeMode,
	type UniformsOfSource,
	type Textures,
	type UniformStream,
} from '@offscreen-webgl/core';

/**
 * Angular's template type checker passes unbound inputs as `any`, which would make every uniform map
 * dynamic. Treat `any` as the input's default, as if it were not bound.
 */
type Bound<T, Default> = 0 extends 1 & T ? Default : T;

/** Copies uniform arrays so later mutation of an input array is detected. */
function copyUniforms(uniforms: object | undefined): UniformRecord | undefined {
	if (!uniforms) return undefined;
	const copy: UniformRecord = {};
	for (const [name, value] of Object.entries(uniforms) as [WebGLUniformName, UniformValue][])
		copy[name] = Array.isArray(value) ? [...value] : value;
	return copy;
}

@Component({
	selector: 'offscreen-webgl-view',
	template: '',
	host: { style: 'display:block;width:100%;height:100%' },
	changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OffscreenWebGL<
	const V extends string = '',
	const F extends string | string[][] = '',
	const VURL extends string | undefined = undefined,
	const FURL extends string | string[][] | undefined = undefined,
> implements OnInit {
	readonly vertexShader = input<V>();
	readonly vertexShaderURL = input<VURL>();
	readonly fragmentShader = input<F>();
	readonly fragmentShaderURL = input<FURL>();
	/** Render with WebGL2 (`unsupported` error where unavailable). Default `true`; `false` uses WebGL1. */
	readonly webgl2 = input<boolean>();
	readonly refreshRate = input<number>();
	readonly disableResizeObserver = input<boolean>();
	readonly pauseWhenHidden = input<boolean>();
	/** Development only: show an overlay with frame rate, paint time, mode, size and status. */
	readonly stats = input<boolean>();
	/** `u_*` uniforms, typed from the shader sources when they are literals. */
	readonly uniforms =
		input<
			ShaderUniformProps<
				Bound<NoInfer<V>, ''>,
				Bound<NoInfer<F>, ''>,
				Bound<NoInfer<VURL>, undefined>,
				Bound<NoInfer<FURL>, undefined>
			>
		>();
	// Annotated: the inferred type references a core type that is not exported.
	readonly textures: InputSignal<Textures | undefined> = input<Textures>();
	readonly uniformStream: InputSignal<UniformStream | undefined> = input<UniformStream>();
	/** Render with a specific runtime, e.g. `createRuntime({ mode: 'main-thread' })`. Read on mount. */
	readonly runtime = input<Runtime>();
	readonly ready = output<void>();
	/** Errors are always handled here, so the element never logs them. */
	readonly error = output<OffscreenWebGLError>();

	constructor() {
		const { nativeElement: host } = inject<ElementRef<HTMLElement>>(ElementRef);
		let element: OffscreenWebGLElement | undefined;
		let listeners: AbortController | undefined;
		inject(DestroyRef).onDestroy(() => {
			listeners?.abort();
			element?.remove();
		});

		afterRenderEffect({
			write: () => {
				if (!element) {
					const defined = defineOffscreenWebGL();
					if (Result.isErr(defined)) {
						this.error.emit(defined.error);
						return;
					}
					element = host.ownerDocument.createElement(DEFAULT_TAG_NAME) as OffscreenWebGLElement;
					const { signal } = (listeners = new AbortController());
					element.addEventListener('ready', () => this.ready.emit(), { signal });
					element.addEventListener(
						'error',
						(event) => {
							// Outputs cannot tell whether anything is bound, so the event is always handled here.
							event.preventDefault();
							this.error.emit(event.detail);
						},
						{ signal }
					);
				}

				// The element diffs values, so unchanged inputs never reach the renderer.
				element.runtime = this.runtime() ?? null;
				element.configure({
					vertexShader: this.vertexShader(),
					vertexShaderURL: this.vertexShaderURL(),
					fragmentShader: this.fragmentShader(),
					fragmentShaderURL: this.fragmentShaderURL(),
					webgl2: this.webgl2(),
					refreshRate: this.refreshRate(),
					disableResizeObserver: this.disableResizeObserver(),
					pauseWhenHidden: this.pauseWhenHidden(),
					stats: this.stats(),
					uniforms: copyUniforms(this.uniforms()),
					textures: this.textures(),
					uniformStream: this.uniformStream(),
				});
				if (element.parentNode !== host) host.append(element);
			},
		});
	}

	/** Starts the worker before the first render, once inputs are set. */
	ngOnInit() {
		if (typeof window !== 'undefined') (this.runtime() ?? getDefaultRuntime()).prewarm();
	}
}
