import corePackage from '../../../packages/core/package.json' with { type: 'json' };
import reactPackage from '../../../packages/react/package.json' with { type: 'json' };

const elementImport = "import { defineOffscreenWebGL } from '@offscreen-webgl/core';";
const size = 'width: 400px; height: 400px;';
const indent = (code: string, prefix: string) => code.replace(/^(?=\S|[ \t]+\S)/gm, prefix);

export interface CodeExample {
	label: string;
	lang: 'tsx' | 'vue' | 'svelte' | 'jsx' | 'html';
	code: string;
}

export interface InstallExample {
	label: string;
	command: string;
}

interface FrameworkExampleSources {
	react: string;
	source: string;
	setup: string;
	imports?: string;
}

function frameworkExamples({ react, source, setup, imports = elementImport }: FrameworkExampleSources): CodeExample[] {
	const mounted = `defineOffscreenWebGL();\n${setup}`;
	const declarations = `\n\n${source}`;

	return [
		{ label: 'React', lang: 'tsx', code: react },
		{
			label: 'Vue',
			lang: 'vue',
			code: `<script setup>
import { onMounted, useTemplateRef } from 'vue';
${imports}${declarations}

const shaderView = useTemplateRef('shaderView');

onMounted(() => {
  const view = shaderView.value;
${indent(mounted, '  ')}
});
</script>

<template>
  <div style="${size}">
    <offscreen-webgl ref="shaderView"></offscreen-webgl>
  </div>
</template>`,
		},
		{
			label: 'Svelte',
			lang: 'svelte',
			code: `<script>
  import { onMount } from 'svelte';
${indent(imports + declarations, '  ')}

  let view = $state();

  onMount(() => {
${indent(mounted, '    ')}
  });
</script>

<div style="${size}">
  <offscreen-webgl bind:this={view}></offscreen-webgl>
</div>`,
		},
		{
			label: 'Solid',
			lang: 'jsx',
			code: `import { onSettled } from 'solid-js';
${imports}${declarations}

export default function App() {
  let view;
  onSettled(() => {
${indent(mounted, '    ')}
  });

  return (
    <div style="${size}">
      <offscreen-webgl ref={view}></offscreen-webgl>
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
${indent(imports + declarations, '      ')}

      const view = document.querySelector('offscreen-webgl');
${indent(mounted, '      ')}
    </script>
  </body>
</html>`,
		},
	];
}

const packageManagers = [
	['npm', 'npm install'],
	['pnpm', 'pnpm add'],
	['Yarn', 'yarn add'],
	['Bun', 'bun add'],
];

export const install = [
	{ id: 'install-react', heading: 'React', pkg: reactPackage },
	{ id: 'install-core', heading: 'Vue, Svelte, Solid, or Vanilla', pkg: corePackage },
].map(({ id, heading, pkg }) => ({
	id,
	heading,
	examples: packageManagers.map(([label, command]) => ({
		label,
		command: `${command} ${pkg.name}${label === 'pnpm' ? `@${pkg.version}` : ''}`,
	})),
}));

export const quickStart = (() => {
	const source = `const shader = \`
  precision highp float;
  uniform vec2 u_resolution;

  void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    gl_FragColor = vec4(uv.x, uv.y, 0.0, 1.0);
  }
\`;`;
	return frameworkExamples({
		source,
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
	const source = `const colorShader = \`
  precision highp float;
  uniform vec3 u_color;
  uniform float u_opacity;
  void main() { gl_FragColor = vec4(u_color, u_opacity); }
\`;`;
	return frameworkExamples({
		source,
		setup: `view.configure({ fragmentShader: colorShader, uniforms: { u_color: [1, 0.4, 0.2], u_opacity: 0.8 } });`,
		react: `import { OffscreenWebGL } from '@offscreen-webgl/react';

${source}

export default function App() {
  return (
    <div style={{ width: 400, height: 400 }}>
      <OffscreenWebGL fragmentShader={colorShader} u_color={[1, 0.4, 0.2]} u_opacity={0.8} />
    </div>
  );
}`,
	});
})();

export const streaming = (() => {
	const source = `const mouseShader = \`
  precision highp float;
  uniform vec2 u_resolution;
  uniform vec2 u_mouse;
  uniform float u_scroll;
  void main() {
    vec2 mouse = u_mouse / u_resolution;
    gl_FragColor = vec4(mouse, u_scroll, 1.0);
  }
\`;`;
	return frameworkExamples({
		source,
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
	const source = `const shader = \`
  precision highp float;
  uniform float u_time;

  void main() {
    gl_FragColor = vec4(vec3(0.5 + 0.5 * sin(u_time)), 1.0);
  }
\`;`;
	return frameworkExamples({
		source,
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
	const source = `const firstPass = \`
  precision highp float;
  uniform vec2 u_resolution;
  void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    gl_FragColor = vec4(uv, 0.0, 1.0);
  }
\`;

const secondPass = \`
  precision highp float;
  uniform vec2 u_resolution;
  uniform sampler2D u_buffer0;
  void main() {
    vec3 color = texture2D(u_buffer0, gl_FragCoord.xy / u_resolution).rgb;
    gl_FragColor = vec4(color.bgr, 1.0);
  }
\`;

const finalPass = secondPass.replace('color.bgr', 'sqrt(color)');`;
	return frameworkExamples({
		source,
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
	const source = `// Deliberately invalid GLSL to demonstrate the error handler.
const shader = 'invalid shader source';`;
	return frameworkExamples({
		source,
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
