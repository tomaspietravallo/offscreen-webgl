import { readFile, writeFile } from 'node:fs/promises';
import { load } from 'cheerio';
import rehypeParse from 'rehype-parse';
import rehypeRemark from 'rehype-remark';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';

async function writeMarkdown(output: URL, htmlPath: string, markdownPath: string, pageUrl: URL) {
	const html = await readFile(new URL(htmlPath, output), 'utf8');
	const $ = load(html);
	const main = $('main');
	if (main.length !== 1) throw new Error('Expected one documentation main element');

	main.find('script, style, astro-island, [data-agent-docs-exclude]').remove();
	main.find('a[href]').each((_, anchor) => {
		const link = $(anchor);
		const href = link.attr('href');
		if (href !== undefined) link.attr('href', new URL(href, pageUrl).href);
	});
	main.find('pre[data-language]').each((_, pre) => {
		$(pre)
			.children('code')
			.addClass(`language-${$(pre).attr('data-language')}`);
	});

	const markdown = await unified()
		.use(rehypeParse, { fragment: true })
		.use(rehypeRemark)
		.use(remarkGfm)
		.use(remarkStringify, { bullet: '-' })
		.process(main.html() ?? '');
	// Static hosts can serve text/markdown without a charset. A BOM tells browsers to use UTF-8.
	await writeFile(new URL(markdownPath, output), `\uFEFF${markdown}`);
}

export async function writeAgentDocs(output: URL, docsUrl: URL) {
	const markdownUrl = new URL('index.md', docsUrl);
	const setupUrl = new URL('setup-notes/', docsUrl);
	const setupMarkdownUrl = new URL('setup-notes.md', docsUrl);
	const index = `# offscreen-webgl

> Render WebGL fragment shaders off the main thread using a custom element or the React wrapper.

## Documentation

- [offscreen-webgl documentation](${markdownUrl.href}): Installation, quick start, API reference, uniforms, multi-pass rendering, and browser compatibility.
- [Setup notes](${setupMarkdownUrl.href}): Vue and Solid setup, plain HTML hosting, and shader URLs.
`;

	await Promise.all([
		writeMarkdown(output, 'index.html', 'index.md', docsUrl),
		writeMarkdown(output, 'setup-notes/index.html', 'setup-notes.md', setupUrl),
		writeFile(new URL('llms.txt', output), index),
	]);
}
