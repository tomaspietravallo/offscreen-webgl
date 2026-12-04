export interface ShaderRange {
	from: number;
	to: number;
}

export function composeSnippet(parts: readonly string[], shaders: readonly string[]) {
	let code = parts[0];
	const ranges = shaders.map((source, index) => {
		const from = code.length;
		const to = from + source.length;
		code += source + parts[index + 1];
		return { from, to };
	});
	return { code, ranges };
}

export function escapeShaderLiteral(source: string) {
	return source
		.replaceAll('\\', '\\\\')
		.replaceAll('`', '\\`')
		.replaceAll('${', '\\${')
		.replace(/<(?=\/script\b)/gi, '\\x3c');
}
