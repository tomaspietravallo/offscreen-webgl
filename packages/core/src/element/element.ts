/**
 * `<offscreen-webgl>`: the custom element that holds all behaviour. The class is a thin shell over a
 * controller. It is created inside a factory so importing this module never touches `HTMLElement`
 * (SSR-safe, no side effects).
 */
import type { RecordOptions, SnapshotOptions } from '../capture/options';
import type { OffscreenWebGLError } from '../errors';
import type { Result } from '../fx/result';
import { getDefaultRuntime, type Runtime } from '../runtime';
import { isUniformName, parseUniformAttribute, type UniformRecord } from '../uniforms';
import { defaultConfig, type OffscreenWebGLConfig } from './config';
import { createController, type Controller, type ViewState } from './controller';

declare const process: { env: Record<string, string | undefined> };

export interface OffscreenWebGLEventMap {
	/** Fired when rendering starts, and again after the WebGL context is restored. */
	ready: Event;
	/** Cancelable. Call `preventDefault()` to mark it handled; unhandled errors are logged once in development. */
	error: CustomEvent<OffscreenWebGLError>;
}

export interface OffscreenWebGLElement extends HTMLElement, OffscreenWebGLConfig {
	/** Runtime to render with (worker or main thread). Read when the element connects. Defaults to the shared runtime. */
	runtime: Runtime | null;
	readonly state: ViewState;
	/** Sets several properties at once: one diff and one update instead of one per property. */
	configure(patch: Partial<OffscreenWebGLConfig>): void;
	/** The current frame as an image. Fails with `invalid-state` until the element is ready. */
	snapshot(options?: SnapshotOptions): Promise<Result<Blob, OffscreenWebGLError>>;
	/** Encodes the output into a WebM or MP4 file. Aborted when the element disconnects. */
	record(options: RecordOptions): Promise<Result<Blob, OffscreenWebGLError>>;
	addEventListener<K extends keyof OffscreenWebGLEventMap>(
		type: K,
		listener: (this: OffscreenWebGLElement, event: OffscreenWebGLEventMap[K]) => unknown,
		options?: boolean | AddEventListenerOptions
	): void;
	addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
	removeEventListener<K extends keyof OffscreenWebGLEventMap>(
		type: K,
		listener: (this: OffscreenWebGLElement, event: OffscreenWebGLEventMap[K]) => unknown,
		options?: boolean | EventListenerOptions
	): void;
	removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
}

export type OffscreenWebGLElementConstructor = { new (): OffscreenWebGLElement; readonly observedAttributes: string[] };

const CONFIG_KEYS = Object.keys(defaultConfig) as (keyof OffscreenWebGLConfig)[];

const readNumber = (value: string | null, fallback: number) => (value === null || value.trim() === '' ? fallback : Number(value));

/** Kebab-case attributes mapped onto the config. Attributes flow into properties, never the other way. */
const ATTRIBUTES: Record<string, (value: string | null) => Partial<OffscreenWebGLConfig>> = {
	'vertex-shader': (value) => ({ vertexShader: value ?? undefined }),
	'vertex-shader-url': (value) => ({ vertexShaderURL: value ?? undefined }),
	'fragment-shader': (value) => ({ fragmentShader: value ?? undefined }),
	'fragment-shader-url': (value) => ({ fragmentShaderURL: value ?? undefined }),
	'refresh-rate': (value) => ({ refreshRate: readNumber(value, defaultConfig.refreshRate) }),
	'disable-resize-observer': (value) => ({ disableResizeObserver: value !== null && value !== 'false' }),
	'pause-when-hidden': (value) => ({ pauseWhenHidden: value === null || value !== 'false' }),
	stats: (value) => ({ stats: value !== null && value !== 'false' }),
};

const isProduction = (): boolean => {
	try {
		return process.env.NODE_ENV === 'production';
	} catch {
		return false;
	}
};

const setFlags = (target: HTMLElement, state: ViewState) => {
	target.dataset.loading = String(state.loading);
	target.dataset.ready = String(state.ready);
	target.dataset.error = String(!!state.error);
};

export const BRAND = '__offscreenWebGL';

export function createOffscreenWebGLElement(): OffscreenWebGLElementConstructor {
	class OffscreenWebGLElementImpl extends HTMLElement {
		static readonly [BRAND] = true;
		static readonly observedAttributes = Object.keys(ATTRIBUTES);

		private runtimeOverride: Runtime | null = null;
		private canvas: HTMLCanvasElement | null = null;
		private attributeObserver: MutationObserver | null = null;
		private logged = new Set<string>();
		readonly controller: Controller = createController({
			runtime: () => this.runtime ?? getDefaultRuntime(),
			onState: (state) => [this, this.canvas].forEach((target) => target && setFlags(target, state)),
			onReady: () => this.dispatchEvent(new Event('ready')),
			onError: (error) => this.emitError(error),
		});

		get runtime(): Runtime | null {
			return this.runtimeOverride;
		}
		set runtime(runtime: Runtime | null) {
			this.runtimeOverride = runtime ?? null;
		}

		get state(): ViewState {
			return this.controller.state;
		}

		configure(patch: Partial<OffscreenWebGLConfig>) {
			this.controller.update(patch);
		}

		snapshot(options?: SnapshotOptions) {
			return this.controller.snapshot(options);
		}

		record(options: RecordOptions) {
			return this.controller.record(options);
		}

		connectedCallback() {
			this.upgradeProperties();
			// Deferred so the parser has added children and frameworks have set properties.
			queueMicrotask(() => {
				if (!this.isConnected) return;
				this.readUniformAttributes();
				this.controller.connect(this.ensureCanvas());
			});
		}

		disconnectedCallback() {
			// Deferred: moving an element disconnects and reconnects it within the same task.
			queueMicrotask(() => {
				if (this.isConnected) return;
				this.attributeObserver?.disconnect();
				this.attributeObserver = null;
				this.controller.disconnect();
			});
		}

		attributeChangedCallback(name: string, _previous: string | null, value: string | null) {
			this.controller.update(ATTRIBUTES[name](value));
		}

		private ensureCanvas(): HTMLCanvasElement {
			if (this.canvas?.parentNode !== this) {
				this.canvas = this.querySelector(':scope > canvas') ?? this.appendChild(this.ownerDocument.createElement('canvas'));
				setFlags(this.canvas, this.state);
			}
			return this.canvas;
		}

		/** `u_*` attributes become uniforms, e.g. `u_speed="2"` or `u_color="1, 0, 0"`. */
		private readUniformAttributes() {
			const uniforms: UniformRecord = {};
			for (const { name, value } of Array.from(this.attributes)) {
				if (!isUniformName(name)) continue;
				const parsed = parseUniformAttribute(name, value);
				if (parsed._tag === 'Ok') uniforms[name] = parsed.value;
				else this.emitError(parsed.error);
			}
			this.controller.setAttributeUniforms(uniforms);
			if (this.attributeObserver || typeof MutationObserver === 'undefined') return;
			this.attributeObserver = new MutationObserver((records) => {
				if (records.some(({ attributeName }) => attributeName && isUniformName(attributeName))) this.readUniformAttributes();
			});
			this.attributeObserver.observe(this, { attributes: true });
		}

		/** Properties assigned before the element was defined shadow the accessors; re-apply them. */
		private upgradeProperties() {
			const self = this as unknown as Record<string, unknown>;
			[...CONFIG_KEYS, 'runtime'].forEach((key) => {
				if (!Object.prototype.hasOwnProperty.call(self, key)) return;
				const value = self[key];
				delete self[key];
				self[key] = value;
			});
		}

		private emitError(error: OffscreenWebGLError) {
			if (!this.dispatchEvent(new CustomEvent('error', { detail: error, cancelable: true }))) return;
			const key = `${error.kind}:${error.message}`;
			if (isProduction() || this.logged.has(key)) return;
			this.logged.add(key);
			console.error('[OffscreenWebGL]', error);
		}
	}

	// One accessor per config key, routed through the controller.
	CONFIG_KEYS.forEach((key) =>
		Object.defineProperty(OffscreenWebGLElementImpl.prototype, key, {
			configurable: true,
			enumerable: true,
			get(this: OffscreenWebGLElementImpl) {
				return this.controller.config[key];
			},
			set(this: OffscreenWebGLElementImpl, value: unknown) {
				this.controller.update({ [key]: value });
			},
		})
	);

	return OffscreenWebGLElementImpl as unknown as OffscreenWebGLElementConstructor;
}
