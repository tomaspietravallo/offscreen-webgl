import { readFile, writeFile } from 'node:fs/promises';
import { load } from 'cheerio';
import rehypeParse from 'rehype-parse';
import rehypeRemark from 'rehype-remark';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';
import { quickStart } from '../src/examples/code-examples.ts';

async function readContent(output: URL, htmlPath: string, pageUrl: URL) {
	const html = await readFile(new URL(htmlPath, output), 'utf8');
	const $ = load(html);
	const main = $('main');
	if (main.length !== 1) throw new Error('Expected one documentation main element');

	main.find('script, style, astro-island, [data-agent-docs-exclude]').remove();
	main.find('a[href]').each((_, anchor) => {
		const link = $(anchor);
		const href = link.attr('href');
		// Keep links to sections within the same guide, and resolve links to other pages.
		if (href !== undefined && !href.startsWith('#')) link.attr('href', new URL(href, pageUrl).href);
	});
	main.find('pre[data-language]').each((_, pre) => {
		$(pre)
			.children('code')
			.addClass(`language-${$(pre).attr('data-language')}`);
	});
	return { $, main };
}

const markdownProcessor = unified()
	.use(rehypeParse, { fragment: true })
	.use(rehypeRemark)
	.use(remarkGfm)
	.use(remarkStringify, { bullet: '-' });

async function toMarkdown(html: string) {
	return String(await markdownProcessor.process(html));
}

async function writeMarkdown(output: URL, path: string, markdown: string) {
	// Static hosts can serve text/markdown without a charset. A BOM tells browsers to use UTF-8.
	await writeFile(new URL(path, output), `\uFEFF${markdown}`);
}

export async function writeAgentDocs(output: URL, docsUrl: URL) {
	const setupUrl = new URL('setup-notes/', docsUrl);
	const setupMarkdownUrl = new URL('setup-notes.md', docsUrl);
	const guides = quickStart.examples.map(({ label }) => ({
		label,
		path: `${label.toLowerCase()}.md`,
	}));
	const directory = guides
		.map(({ label, path }) => {
			const description = label === 'Vanilla' ? 'Plain HTML and JavaScript' : `${label} adapter`;
			return `- [${label}](${new URL(path, docsUrl).href}): ${description} installation, examples, and API reference.`;
		})
		.join('\n');
	const index = `# offscreen-webgl

> Render WebGL fragment shaders off the main thread using an OffscreenCanvas, a shared web worker, and a framework adapter or custom element.

Choose the guide for the project's framework. Use Vanilla for plain HTML and JavaScript. Each guide includes installation commands, a quick start, uniforms and animation, multi-pass rendering, error handling, and browser requirements.

## Framework guides

${directory}

## Optional

- [Setup notes](${setupMarkdownUrl.href}): Framework build configuration, plain HTML hosting, and shader URLs.
`;

	const [{ $, main }, { main: setup }] = await Promise.all([
		readContent(output, 'index.html', docsUrl),
		readContent(output, 'setup-notes/index.html', setupUrl),
	]);

	await Promise.all([
		...guides.map(async ({ label, path }) => {
			const guide = main.clone();
			guide.find('h1').text(`offscreen-webgl for ${label}`);
			guide.find('[data-install-framework]').not(`[data-install-framework="${label}"]`).remove();
			guide.find('[data-example-framework]').not(`[data-example-framework="${label}"]`).remove();

			guide
				.find('.code-tab-caption')
				.filter((_, caption) => $(caption).text() === label)
				.remove();
			guide.find(`a[href="${setupUrl.href}"]`).attr('href', setupMarkdownUrl.href);
			await writeMarkdown(output, path, await toMarkdown(guide.html() ?? ''));
		}),
		toMarkdown(setup.html() ?? '').then((markdown) => writeMarkdown(output, 'setup-notes.md', markdown)),
		writeMarkdown(output, 'index.md', index),
		writeFile(new URL('llms.txt', output), index),
	]);
}
