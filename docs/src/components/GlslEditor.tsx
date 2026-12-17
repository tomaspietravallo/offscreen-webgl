import { EditorView } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useMemo } from 'react';
import { tags } from '@lezer/highlight';
import { draculaInit } from '@uiw/codemirror-theme-dracula';
import { glsl } from 'codemirror-lang-glsl';

const glslTheme = draculaInit({
	settings: { background: '#09090a', gutterBackground: '#09090a', gutterForeground: '#a0a0a8' },
	styles: [
		{ tag: tags.typeName, color: '#8be9fd' },
		{ tag: tags.number, color: '#bd93f9' },
		{ tag: tags.function(tags.variableName), color: '#f1fa8c' },
	],
});

const glslLanguage = glsl();

interface Props {
	source: string;
	onChange: (source: string) => void;
	label: string;
	className?: string;
	height: string;
}

export default function GlslEditor({ source, onChange, label, className, height }: Props) {
	const extensions = useMemo(
		() => [glslLanguage, EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false', autocapitalize: 'off' })],
		[label]
	);

	return (
		<CodeMirror
			className={className}
			value={source}
			onChange={onChange}
			extensions={extensions}
			theme={glslTheme}
			height={height}
			indentWithTab={false}
		/>
	);
}
