import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { createUniformStream, OffscreenWebGL, type OffscreenWebGLError } from '../../../packages/react/src';
import type { EditableSnippet, ExamplePreview } from '../examples/code-examples.ts';

const InlineExampleEditor = lazy(() => import('./InlineExampleEditor.tsx'));

interface Props {
	spec: ExamplePreview;
	label: string;
	groupId: string;
	templates: EditableSnippet[];
}

export default function LiveExample({ spec, label, groupId, templates }: Props) {
	const [original] = useState(() => (typeof spec.fragmentShader === 'string' ? [spec.fragmentShader] : spec.fragmentShader.flat()));
	const [sources, setSources] = useState(original);
	const [compiled, setCompiled] = useState(original);
	const [active, setActive] = useState<{ target: HTMLElement; template: EditableSnippet } | null>(null);
	const [revision, setRevision] = useState(0);
	const [error, setError] = useState<OffscreenWebGLError | null>(null);
	const [stream] = useState(() => (spec.interaction === 'pointer' ? createUniformStream({ u_mouse: [-1, -1], u_scroll: 0 }) : undefined));

	useEffect(() => {
		const tabs = document.getElementById(groupId);
		if (!tabs) return;

		const selectEditor = () => {
			const target = tabs.querySelector<HTMLElement>('[data-code-panel]:not([hidden]) [data-inline-editor]');
			if (!target) return;
			const template = templates[Number(target.dataset.inlineEditor)];
			if (!template) return;
			setActive({ target, template });
			const reset = target.parentElement?.querySelector<HTMLButtonElement>('[data-reset-glsl]');
			if (reset) reset.hidden = false;
		};
		const restore = (event: MouseEvent) => {
			const reset = event.target instanceof Element ? event.target.closest('[data-reset-glsl]') : null;
			if (!reset) return;
			const icon = reset.querySelector('svg');
			if (icon && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
				for (const animation of icon.getAnimations()) animation.cancel();
				icon.animate([{ transform: 'rotate(0turn)' }, { transform: 'rotate(-1turn)' }], {
					duration: 300,
					easing: 'ease-out',
				});
			}
			setSources(original);
			setRevision((value) => value + 1);
		};
		selectEditor();
		tabs.addEventListener('example-tab-change', selectEditor);
		tabs.addEventListener('click', restore);
		return () => {
			tabs.removeEventListener('example-tab-change', selectEditor);
			tabs.removeEventListener('click', restore);
		};
	}, [groupId, original, templates]);

	useEffect(() => {
		if (sources === compiled) return;
		const timer = window.setTimeout(() => {
			setError(null);
			setCompiled(sources);
		}, 350);
		return () => window.clearTimeout(timer);
	}, [sources, compiled]);

	useEffect(() => {
		if (!stream) return;

		const updateScroll = () => {
			const root = document.scrollingElement;
			if (!root) return;

			const scrollRange = root.scrollHeight - root.clientHeight;
			stream.set('u_scroll', scrollRange > 0 ? root.scrollTop / scrollRange : 0);
		};

		updateScroll();
		window.addEventListener('scroll', updateScroll, { passive: true });
		window.addEventListener('resize', updateScroll);
		return () => {
			window.removeEventListener('scroll', updateScroll);
			window.removeEventListener('resize', updateScroll);
		};
	}, [stream]);

	const fragmentShader = useMemo(() => {
		if (typeof spec.fragmentShader === 'string') return compiled[0];
		let offset = 0;
		return spec.fragmentShader.map((group) => {
			const actual = compiled.slice(offset, offset + group.length);
			offset += group.length;
			return actual;
		});
	}, [spec.fragmentShader, compiled]);

	return (
		<>
			<div
				className="live-example-canvas"
				role="region"
				aria-label={`${label} preview`}
				onPointerMove={
					stream &&
					((event) => {
						const target = event.currentTarget;
						const bounds = target.getBoundingClientRect();
						const left = bounds.left + target.clientLeft;
						const bottom = bounds.top + target.clientTop + target.clientHeight;
						stream.set('u_mouse', [
							Math.max(0, event.clientX - left) * devicePixelRatio,
							Math.max(0, bottom - event.clientY) * devicePixelRatio,
						]);
					})
				}
			>
				<OffscreenWebGL
					fragmentShader={fragmentShader}
					uniformStream={stream}
					refreshRate={stream ? 60 : undefined}
					onError={setError}
					onReady={() => setError(null)}
					{...spec.uniforms}
				/>
				{error && (
					<div className="live-example-error" role="status">
						<strong>{error.kind === 'compile' ? 'Shader compilation failed' : 'Preview unavailable'}</strong>
						<span>{error.message}</span>
					</div>
				)}
			</div>
			{active &&
				createPortal(
					<Suspense fallback={null}>
						<InlineExampleEditor key={revision} template={active.template} sources={sources} onChange={setSources} />
					</Suspense>,
					active.target
				)}
		</>
	);
}
