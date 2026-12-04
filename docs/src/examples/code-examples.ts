import type { UniformRecord } from '@offscreen-webgl/core';
import angularPackage from '../../../packages/angular/package.json' with { type: 'json' };
import solidPackage from '../../../packages/solid/package.json' with { type: 'json' };
import sveltePackage from '../../../packages/svelte/package.json' with { type: 'json' };
import vuePackage from '../../../packages/vue/package.json' with { type: 'json' };
import corePackage from '../../../packages/core/package.json' with { type: 'json' };
import reactPackage from '../../../packages/react/package.json' with { type: 'json' };
import { composeSnippet } from './snippet.ts';

// Split the snippets at these markers before rendering documentation.
const shaderSlot = '\0';

const elementImport = "import { defineOffscreenWebGL } from '@offscreen-webgl/core';";
const size = 'width: 400px; height: 400px;';
const indent = (code: string, prefix: string) => code.replace(/^(?=\S|[ \t]+\S)/gm, prefix);

export interface EditableSnippet {
	label: string;
	lang: 'ts' | 'tsx' | 'vue' | 'svelte' | 'jsx' | 'html';
	shaderParts: string[];
}

export interface CodeExample extends EditableSnippet {
	code: string;
}

export interface InstallExample {
	label: string;
	command: string;
}

export interface ExamplePreview {
	fragmentShader: string | string[][];
	uniforms?: UniformRecord;
	interaction?: 'pointer' | 'error';
}

interface FrameworkExampleSources {
	react: string;
	source: string;
	setup: string;
	preview: ExamplePreview;
	bindings: {
		fragmentShader: string;
		uniforms?: string;
		uniformStream?: string;
		refreshRate?: string;
		onError?: string;
	};
	imports?: string;
}

function frameworkExamples({ react, source, setup, preview, bindings, imports = elementImport }: FrameworkExampleSources) {
	const mounted = `defineOffscreenWebGL();\n${setup}`;
	const entries = Object.entries(bindings);
	const pointer = preview.interaction === 'pointer';
	const reportsError = preview.interaction === 'error';
	const stream = pointer ? ', createUniformStream' : '';
	const handlers = (typed = false) =>
		pointer
			? `

const stream = createUniformStream({ u_mouse: [0, 0], u_scroll: 0 });

function movePointer(event${typed ? ': PointerEvent' : ''}) {
${typed ? '  if (!(event.currentTarget instanceof HTMLElement)) return;\n' : ''}  const bounds = event.currentTarget.getBoundingClientRect();
  stream.set('u_mouse', [
    (event.clientX - bounds.left) * devicePixelRatio,
    (bounds.bottom - event.clientY) * devicePixelRatio,
  ]);
}`
			: reportsError
				? `

function report(error${typed ? ': OffscreenWebGLError' : ''}) {
  console.error(error.kind, error.message, error.cause);
}`
				: '';
	const script = (framework: string) => `import { OffscreenWebGL${stream} } from '@offscreen-webgl/${framework}';

${source}${handlers()}`;
	const jsxProps = entries.map(([key, value]) => `${key}={${value}}`).join(' ');
	const vueProps = entries
		.map(([key, value]) => `:${key.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase())}="${value}"`)
		.join(' ');
	const angularProps = entries.map(([key]) => (key === 'onError' ? '(error)="report($event)"' : `[${key}]="${key}"`)).join(' ');

	const angularFields = entries
		.map(([key, value]) =>
			key === 'onError' ? '  readonly report = report;' : `  readonly ${key} = ${value}${key === 'uniforms' ? ' as const' : ''};`
		)
		.join('\n');

	const templates: Omit<CodeExample, 'shaderParts'>[] = [
		{ label: 'React', lang: 'tsx', code: react },
		{
			label: 'Vue',
			lang: 'vue',
			code: `<script setup>
${script('vue')}
</script>

<template>
  <div style="${size}"${pointer ? ' @pointermove="movePointer"' : ''}>
    <OffscreenWebGL ${vueProps} />
  </div>
</template>`,
		},
		{
			label: 'Angular',
			lang: 'ts',
			code: `import { Component } from '@angular/core';
import { OffscreenWebGL${stream}${reportsError ? ', type OffscreenWebGLError' : ''} } from '@offscreen-webgl/angular';

${source}${handlers(true)}

@Component({
  selector: 'app-scene',
  imports: [OffscreenWebGL],
  template: \`
    <div style="${size}"${pointer ? ' (pointermove)="movePointer($event)"' : ''}>
      <offscreen-webgl-view ${angularProps} />
    </div>
  \`,
})
export class Scene {
${angularFields}${pointer ? '\n  readonly movePointer = movePointer;' : ''}
}`,
		},
		{
			label: 'Svelte',
			lang: 'svelte',
			code: `<script>
${indent(script('svelte'), '  ')}
</script>

<div style="${size}"${pointer ? ' onpointermove={movePointer}' : ''}>
  <OffscreenWebGL ${jsxProps} />
</div>`,
		},
		{
			label: 'Solid',
			lang: 'jsx',
			code: `${script('solid')}

export default function App() {
  return (
    <div style="${size}"${pointer ? ' onPointerMove={movePointer}' : ''}>
      <OffscreenWebGL ${jsxProps} />
    </div>
  );
}`,
		},
		{
			label: 'Vanilla',
			lang: 'html',
			code: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Offscreen WebGL example</title>
  </head>
  <body>
    <div style="${size}">
      <offscreen-webgl></offscreen-webgl>
    </div>

    <script type="module">
${indent(`${imports}\n\n${source}`, '      ')}

      const view = document.querySelector('offscreen-webgl');
${indent(mounted, '      ')}
    </script>
  </body>
</html>`,
		},
	];
	const shaders = typeof preview.fragmentShader === 'string' ? [preview.fragmentShader] : preview.fragmentShader.flat();
	const examples: CodeExample[] = templates.map(({ code, ...template }) => {
		const shaderParts = code.split(shaderSlot);
		if (shaderParts.length !== shaders.length + 1) throw new Error(`Incorrect GLSL slots in ${template.label} example`);
		return { ...template, code: composeSnippet(shaderParts, shaders).code, shaderParts };
	});
	return { examples, preview };
}

const packageManagers = [
	['npm', 'npm install'],
	['pnpm', 'pnpm add'],
	['Yarn', 'yarn add'],
	['Bun', 'bun add'],
];

export const install = [
	{ id: 'install-react', heading: 'React', pkg: reactPackage },
	{ id: 'install-core', heading: 'Vanilla', pkg: corePackage },
	{ id: 'install-vue', heading: 'Vue', pkg: vuePackage },
	{ id: 'install-angular', heading: 'Angular', pkg: angularPackage },
	{ id: 'install-svelte', heading: 'Svelte', pkg: sveltePackage },
	{ id: 'install-solid', heading: 'Solid', pkg: solidPackage },
].map(({ id, heading, pkg }) => ({
	id,
	heading,
	examples: packageManagers.map(([label, command]) => ({
		label,
		command: `${command} ${pkg.name}${label === 'pnpm' ? `@${pkg.version}` : ''}`,
	})),
}));

export const quickStart = (() => {
	const shader = `
  precision highp float;
  uniform vec2 u_resolution;

  void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    gl_FragColor = vec4(uv.x, uv.y, 0.0, 1.0);
  }
`;
	const source = `const shader = \`${shaderSlot}\`;`;
	return frameworkExamples({
		source,
		bindings: { fragmentShader: 'shader' },
		preview: { fragmentShader: shader },
		setup: `view.fragmentShader = shader;`,
		react: `import { OffscreenWebGL } from '@offscreen-webgl/react';

${source}

export default function App() {
	return (
		<div style={{ width: 400, height: 400 }}>
			<OffscreenWebGL fragmentShader={shader} />
		</div>
	);
}`,
	});
})();

export const uniforms = (() => {
	const colorShader = `
  precision highp float;
  uniform vec3 u_color;
  uniform float u_opacity;
  void main() { gl_FragColor = vec4(u_color, u_opacity); }
`;
	const source = `const colorShader = \`${shaderSlot}\`;`;
	const uniformValues = { u_color: [1, 0.4, 0.2], u_opacity: 0.8 };
	const uniformMap = `{ u_color: ${JSON.stringify(uniformValues.u_color)}, u_opacity: ${uniformValues.u_opacity} }`;
	return frameworkExamples({
		source,
		bindings: { fragmentShader: 'colorShader', uniforms: uniformMap },
		preview: { fragmentShader: colorShader, uniforms: uniformValues },
		setup: `view.configure({ fragmentShader: colorShader, uniforms: ${uniformMap} });`,
		react: `import { OffscreenWebGL } from '@offscreen-webgl/react';

${source}

export default function App() {
  return (
    <div style={{ width: 400, height: 400 }}>
      <OffscreenWebGL fragmentShader={colorShader} u_color={${JSON.stringify(uniformValues.u_color)}} u_opacity={${uniformValues.u_opacity}} />
    </div>
  );
}`,
	});
})();

export const streaming = (() => {
	const mouseShader = `
  precision highp float;
  uniform vec2 u_resolution;
  uniform vec2 u_mouse;
  uniform float u_scroll;
  void main() {
    vec2 mouse = u_mouse / u_resolution;
    gl_FragColor = vec4(mouse, u_scroll, 1.0);
  }
`;
	const source = `const mouseShader = \`${shaderSlot}\`;`;
	return frameworkExamples({
		source,
		bindings: { fragmentShader: 'mouseShader', uniformStream: 'stream', refreshRate: '60' },
		preview: { fragmentShader: mouseShader, interaction: 'pointer' },
		setup: `const stream = createUniformStream({ u_mouse: [0, 0], u_scroll: 0 });
view.configure({ fragmentShader: mouseShader, uniformStream: stream, refreshRate: 60 });
view.addEventListener('pointermove', (event) => {
  const bounds = view.getBoundingClientRect();
  stream.set('u_mouse', [
    (event.clientX - bounds.left) * devicePixelRatio,
    (bounds.bottom - event.clientY) * devicePixelRatio,
  ]);
});`,
		imports: "import { createUniformStream, defineOffscreenWebGL } from '@offscreen-webgl/core';",
		react: `import { useState } from 'react';
import { createUniformStream, OffscreenWebGL } from '@offscreen-webgl/react';

${source}

export default function MouseShader() {
	const [stream] = useState(() => createUniformStream({ u_mouse: [0, 0], u_scroll: 0 }));
	return (
		<div
			style={{ width: 400, height: 400 }}
			onPointerMove={(event) => {
				const bounds = event.currentTarget.getBoundingClientRect();
				stream.set('u_mouse', [
					(event.clientX - bounds.left) * devicePixelRatio,
					(bounds.bottom - event.clientY) * devicePixelRatio,
				]);
			}}
		>
			<OffscreenWebGL fragmentShader={mouseShader} uniformStream={stream} refreshRate={60} />
		</div>
	);
}`,
	});
})();

export const animation = (() => {
	const shader = `
  precision highp float;
  uniform float u_time;

  void main() {
    gl_FragColor = vec4(vec3(0.5 + 0.5 * sin(u_time)), 1.0);
  }
`;
	const source = `const shader = \`${shaderSlot}\`;`;
	return frameworkExamples({
		source,
		bindings: { fragmentShader: 'shader' },
		preview: { fragmentShader: shader },
		setup: `view.fragmentShader = shader;`,
		react: `import { OffscreenWebGL } from '@offscreen-webgl/react';

${source}

export default function App() {
  return (
    <div style={{ width: 400, height: 400 }}>
      <OffscreenWebGL fragmentShader={shader} />
    </div>
  );
}`,
	});
})();

export const multipass = (() => {
	const firstPass = `
  precision highp float;
  uniform vec2 u_resolution;
  void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    gl_FragColor = vec4(uv, 0.0, 1.0);
  }
`;
	const secondPass = `
  precision highp float;
  uniform vec2 u_resolution;
  uniform sampler2D u_buffer0;
  void main() {
    vec3 color = texture2D(u_buffer0, gl_FragCoord.xy / u_resolution).rgb;
    gl_FragColor = vec4(color.bgr, 1.0);
  }
`;
	const finalPass = secondPass.replace('color.bgr', 'sqrt(color)');
	const source = `const firstPass = \`${shaderSlot}\`;

const secondPass = \`${shaderSlot}\`;

const finalPass = \`${shaderSlot}\`;`;
	return frameworkExamples({
		source,
		bindings: { fragmentShader: '[[firstPass, secondPass], [finalPass]]' },
		preview: { fragmentShader: [[firstPass, secondPass], [finalPass]] },
		setup: `view.fragmentShader = [[firstPass, secondPass], [finalPass]];`,
		react: `import { OffscreenWebGL } from '@offscreen-webgl/react';

${source}

export default function App() {
  return (
    <div style={{ width: 400, height: 400 }}>
      <OffscreenWebGL fragmentShader={[[firstPass, secondPass], [finalPass]]} />
    </div>
  );
}`,
	});
})();

export const errors = (() => {
	const shader = 'invalid shader source';
	const source = `// Deliberately invalid GLSL to demonstrate the error handler.
const shader = \`${shaderSlot}\`;`;
	return frameworkExamples({
		source,
		bindings: { fragmentShader: 'shader', onError: 'report' },
		preview: { fragmentShader: shader, interaction: 'error' },
		setup: `view.addEventListener('error', (event) => {
  event.preventDefault();
  const { kind, message, cause } = event.detail;
  console.error(kind, message, cause);
});
view.fragmentShader = shader;`,
		react: `import { OffscreenWebGL, type OffscreenWebGLError } from '@offscreen-webgl/react';

${source}

function report(error: OffscreenWebGLError) {
	console.error(error.kind, error.message, error.cause);
}

export default function App() {
  return (
    <div style={{ width: 400, height: 400 }}>
      <OffscreenWebGL fragmentShader={shader} onError={report} />
    </div>
  );
}`,
	});
})();
