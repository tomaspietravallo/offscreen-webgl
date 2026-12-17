import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { EditorState, StateField } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useCallback, useState } from 'react';
import type { EditableSnippet } from '../examples/code-examples.ts';
import { composeSnippet, escapeShaderLiteral } from '../examples/snippet.ts';

interface Props {
	template: EditableSnippet;
	sources: readonly string[];
	onChange: (shaders: string[]) => void;
}

export default function InlineExampleEditor({ template, sources, onChange }: Props) {
	const [{ code, ranges, extensions }] = useState(() => {
		const { code, ranges: initialRanges } = composeSnippet(template.shaderParts, sources);
		const ranges = StateField.define({
			create: () => initialRanges,
			update: (current, transaction) =>
				transaction.docChanged
					? current.map(({ from, to }) => ({
							from: transaction.changes.mapPos(from, -1),
							to: transaction.changes.mapPos(to, 1),
						}))
					: current,
		});
		const restrictEdits = EditorState.changeFilter.of((transaction) => {
			const editable = transaction.startState.field(ranges);
			let allowed = true;
			transaction.changes.iterChangedRanges((from, to) => {
				if (!editable.some((range) => from >= range.from && to <= range.to)) allowed = false;
			});
			return allowed;
		});
		const language =
			template.lang === 'html' || template.lang === 'vue' || template.lang === 'svelte'
				? html()
				: javascript({ jsx: template.lang.endsWith('x'), typescript: template.lang.startsWith('ts') });
		const extensions = [
			language,
			ranges,
			restrictEdits,
			EditorView.contentAttributes.of({
				'aria-label': `Edit ${template.label} example shader`,
				'aria-description': 'Edit the shader strings to update the live preview.',
				spellcheck: 'false',
			}),
		];
		return { code, ranges, extensions };
	});

	const updateShaders = useCallback(
		(_: string, { state }: ViewUpdate) => onChange(state.field(ranges).map(({ from, to }) => state.sliceDoc(from, to))),
		[onChange, ranges]
	);
	const copySource = composeSnippet(template.shaderParts, sources.map(escapeShaderLiteral)).code;

	return (
		<>
			<CodeMirror
				value={code}
				onChange={updateShaders}
				extensions={extensions}
				theme="dark"
				maxHeight="23rem"
				indentWithTab={false}
			/>
			<span data-copy-source hidden>
				{copySource}
			</span>
		</>
	);
}
