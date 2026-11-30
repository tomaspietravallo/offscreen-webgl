import { OffscreenWebGLError } from '../errors';
import { err, ok, tryCatch, type Result } from '../fx/result';
import { BRAND, createOffscreenWebGLElement, type OffscreenWebGLElementConstructor } from './element';

export const DEFAULT_TAG_NAME = 'offscreen-webgl';

const isOurs = (
	constructor: CustomElementConstructor | undefined
): constructor is OffscreenWebGLElementConstructor & CustomElementConstructor => !!constructor && BRAND in constructor;

/** Default layout: fill the parent, like a block-level canvas. Zero specificity, so any user style wins. */
const installStyles = (tagName: string) => {
	const id = `offscreen-webgl-styles-${tagName}`;
	if (document.getElementById(id)) return;
	const style = document.createElement('style');
	style.id = id;
	style.textContent = `:where(${tagName}){display:block;width:100%;height:100%}:where(${tagName})>:where(canvas){display:block;width:100%;height:100%}`;
	document.head.appendChild(style);
};

/**
 * Registers `<offscreen-webgl>` (or a custom tag). Idempotent, and safe to call during SSR, where it
 * returns an `unsupported` error instead of throwing. Fails if the tag belongs to another element.
 */
export function defineOffscreenWebGL(tagName: string = DEFAULT_TAG_NAME): Result<OffscreenWebGLElementConstructor, OffscreenWebGLError> {
	if (typeof customElements === 'undefined' || typeof HTMLElement === 'undefined') {
		return err(new OffscreenWebGLError('unsupported', 'Custom elements are not supported in this environment'));
	}
	const existing = customElements.get(tagName);
	if (existing) {
		return isOurs(existing)
			? ok(existing)
			: err(new OffscreenWebGLError('invalid-state', `<${tagName}> is already defined by another element`));
	}
	return tryCatch(() => {
		const constructor = createOffscreenWebGLElement();
		customElements.define(tagName, constructor as unknown as CustomElementConstructor);
		installStyles(tagName);
		return constructor;
	}, OffscreenWebGLError.as('invalid-input'));
}
