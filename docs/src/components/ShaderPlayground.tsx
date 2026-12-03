import { glsl } from 'codemirror-lang-glsl';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { draculaInit } from '@uiw/codemirror-theme-dracula';
import CodeMirror from '@uiw/react-codemirror';
import { useEffect, useState } from 'react';
import type { OffscreenWebGLError } from '@offscreen-webgl/core';
import { OffscreenWebGL } from '../../../packages/react/src';
import { examples, type ShaderExample } from '../shaders/examples.ts';

const editorTheme = draculaInit({
	settings: { background: '#09090a', gutterBackground: '#09090a', gutterForeground: '#a0a0a8' },
	styles: [
		{ tag: tags.typeName, color: '#8be9fd' },
		{ tag: tags.number, color: '#bd93f9' },
		{ tag: tags.function(tags.variableName), color: '#f1fa8c' },
	],
});
const editorExtensions = [
	glsl(),
	EditorView.contentAttributes.of({ 'aria-labelledby': 'fragment-source-label', spellcheck: 'false', autocapitalize: 'off' }),
];

export default function ShaderPlayground() {
	const [example, setExample] = useState(() => {
		const id = new URLSearchParams(window.location.search).get('shader');
		return examples.find((preset) => preset.id === id) ?? examples[0];
	});
	const [source, setSource] = useState(example.source);
	const [compiledSource, setCompiledSource] = useState(source);
	const [compileError, setCompileError] = useState<OffscreenWebGLError | null>(null);

	useEffect(() => {
		if (source === compiledSource) return;
		const timer = window.setTimeout(() => {
			setCompileError(null);
			setCompiledSource(source);
		}, 350);
		return () => window.clearTimeout(timer);
	}, [source, compiledSource]);

	const pending = source !== compiledSource;
	const error = pending ? null : compileError;

	function loadExample(preset: ShaderExample) {
		setExample(preset);
		setSource(preset.source);
	}

	return (
		<div className="shader-workspace">
			<div className="shader-toolbar">
				<label htmlFor="shader-preset">Example</label>
				<select
					id="shader-preset"
					value={example.id}
					onChange={(event) => {
						const preset = examples.find(({ id }) => id === event.target.value);
						if (preset) loadExample(preset);
					}}
				>
					{examples.map((preset) => (
						<option key={preset.id} value={preset.id}>
							{preset.title}
						</option>
					))}
				</select>
				<button type="button" disabled={source === example.source} onClick={() => loadExample(example)}>
					Reset code
				</button>
			</div>
			<div className="shader-panels">
				<div className="shader-panel">
					<div className="shader-panel-heading" id="fragment-source-label">
						Fragment shader · GLSL
					</div>
					<CodeMirror
						className="shader-editor"
						value={source}
						onChange={setSource}
						extensions={editorExtensions}
						theme={editorTheme}
						height="100%"
						indentWithTab={false}
					/>
				</div>
				<div className="shader-panel">
					<div className="shader-panel-heading">Live preview</div>
					<div className="shader-preview" role="img" aria-label="Rendered fragment shader">
						<OffscreenWebGL
							fragmentShader={
								compiledSource.trim() ? compiledSource : 'void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); }'
							}
							onReady={() => setCompileError(null)}
							onError={setCompileError}
						/>
					</div>
				</div>
			</div>
			<div className="shader-status" role="status">
				{pending
					? 'Updating preview…'
					: error
						? error.kind === 'compile' || error.kind === 'link'
							? 'Shader error'
							: 'Preview unavailable'
						: !source.trim() && 'Enter GLSL to render a shader'}
			</div>
			{error && <pre className="shader-error">{error.message}</pre>}
		</div>
	);
}
