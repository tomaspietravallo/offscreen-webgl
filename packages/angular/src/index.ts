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
} from '@angular/core';
import {
	DEFAULT_TAG_NAME,
	defineOffscreenWebGL,
	type OffscreenWebGLConfig,
	type OffscreenWebGLElement,
	type OffscreenWebGLError,
	type Runtime,
} from '@offscreen-webgl/core';
export { createRuntime, createUniformStream, OffscreenWebGLError } from '@offscreen-webgl/core';
export type { Runtime, RuntimeMode, UniformRecord, UniformStream } from '@offscreen-webgl/core';

@Component({
	selector: 'offscreen-webgl-view',
	standalone: true,
	template: '',
	host: { style: 'display:block;width:100%;height:100%' },
	changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OffscreenWebGL {
	readonly vertexShader = input<OffscreenWebGLConfig['vertexShader']>();
	readonly vertexShaderURL = input<OffscreenWebGLConfig['vertexShaderURL']>();
	readonly fragmentShader = input<OffscreenWebGLConfig['fragmentShader']>();
	readonly fragmentShaderURL = input<OffscreenWebGLConfig['fragmentShaderURL']>();
	readonly webgl2 = input<OffscreenWebGLConfig['webgl2']>();
	readonly refreshRate = input<OffscreenWebGLConfig['refreshRate']>();
	readonly disableResizeObserver = input<OffscreenWebGLConfig['disableResizeObserver']>();
	readonly pauseWhenHidden = input<OffscreenWebGLConfig['pauseWhenHidden']>();
	readonly stats = input<OffscreenWebGLConfig['stats']>();
	readonly uniforms = input<OffscreenWebGLConfig['uniforms']>();
	readonly uniformStream: InputSignal<OffscreenWebGLConfig['uniformStream'] | undefined> = input<OffscreenWebGLConfig['uniformStream']>();
	readonly runtime = input<Runtime>();
	readonly ready = output<void>();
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
					if (defined._tag === 'Err') {
						this.error.emit(defined.error);
						return;
					}
					element = host.ownerDocument.createElement(DEFAULT_TAG_NAME) as OffscreenWebGLElement;
					const { signal } = (listeners = new AbortController());
					element.addEventListener('ready', () => this.ready.emit(), { signal });
					element.addEventListener('error', (event) => this.error.emit(event.detail), { signal });
				}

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
					uniforms: this.uniforms(),
					uniformStream: this.uniformStream(),
				});
				if (element.parentNode !== host) host.append(element);
			},
		});
	}
}
