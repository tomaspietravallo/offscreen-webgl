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
	preview?: ExamplePreview;
	bindings: {
		fragmentShader?: string;
		runtime?: string;
		textures?: string;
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
	const pointer = preview?.interaction === 'pointer';
	const reportsError = preview?.interaction === 'error';
	const stream = pointer ? ', createUniformStream' : '';
	const handlers = (typed = false) =>
		pointer
			? `

const stream = createUniformStream({ u_mouse: [-1, -1], u_scroll: 0 });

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
	const shaders = !preview ? [] : typeof preview.fragmentShader === 'string' ? [preview.fragmentShader] : preview.fragmentShader.flat();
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
	{ id: 'install-vue', heading: 'Vue', pkg: vuePackage },
	{ id: 'install-angular', heading: 'Angular', pkg: angularPackage },
	{ id: 'install-svelte', heading: 'Svelte', pkg: sveltePackage },
	{ id: 'install-solid', heading: 'Solid', pkg: solidPackage },
	{ id: 'install-core', heading: 'Vanilla', pkg: corePackage },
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

export const glslImport = frameworkExamples({
	source: "import shader from './image.glsl';",
	bindings: { fragmentShader: 'shader' },
	setup: 'view.fragmentShader = shader;',
	react: `import { OffscreenWebGL } from '@offscreen-webgl/react';
import shader from './image.glsl';

export function Preview() {
  return (
    <div style={{ width: 400, height: 400 }}>
      <OffscreenWebGL fragmentShader={shader} />
    </div>
  );
}`,
});

const runtimeSource = `import { createRuntime } from '@offscreen-webgl/core';

const runtime = createRuntime({
  contextAttributes: { antialias: true, depth: true, stencil: true },
});`;

export const contextAttributes = frameworkExamples({
	source: runtimeSource,
	bindings: { runtime: 'runtime' },
	setup: 'view.runtime = runtime;',
	react: `import { OffscreenWebGL } from '@offscreen-webgl/react';
${runtimeSource}

export function Preview() {
  return (
    <div style={{ width: 400, height: 400 }}>
      <OffscreenWebGL runtime={runtime} />
    </div>
  );
}`,
});

const mediaShader = `const shader = \`precision mediump float;
uniform vec2 u_resolution;
uniform sampler2D u_image;

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  gl_FragColor = texture2D(u_image, vec2(uv.x, 1.0 - uv.y));
}\`;`;

export const imageTexture = frameworkExamples({
	source: mediaShader,
	bindings: { fragmentShader: 'shader', textures: "{ u_image: '/photo.jpg' }" },
	setup: "view.configure({ fragmentShader: shader, textures: { u_image: '/photo.jpg' } });",
	react: `import { OffscreenWebGL } from '@offscreen-webgl/react';

${mediaShader}

export default function Photo() {
  return (
    <div style={{ width: 400, height: 400 }}>
      <OffscreenWebGL fragmentShader={shader} textures={{ u_image: '/photo.jpg' }} />
    </div>
  );
}`,
});

// Keep the permission prompt behind a click and release late grants after unmount.
function cameraHandler(assign: string, framework?: 'angular' | 'react') {
	const signature =
		framework === 'angular'
			? 'start(event: Event)'
			: framework === 'react'
				? 'function start(event: MouseEvent<HTMLButtonElement>)'
				: 'function start(event)';
	return `async ${signature} {
  const button = event.currentTarget;
  ${framework === 'angular' ? 'if (!(button instanceof HTMLButtonElement)) return;\n  ' : ''}button.disabled = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    if (button.isConnected) ${assign};
    else stream.getTracks().forEach(track => track.stop());
  } catch (error) {
    button.disabled = false;
    console.error(error);
  }
}`;
}

const cameraTemplates: Omit<CodeExample, 'shaderParts'>[] = [
	{
		label: 'React',
		lang: 'tsx',
		code: `import { useEffect, useState, type MouseEvent } from 'react';
import { OffscreenWebGL } from '@offscreen-webgl/react';

${mediaShader}

export default function Camera() {
  const [camera, setCamera] = useState<MediaStream>();
  useEffect(() => () => camera?.getTracks().forEach(track => track.stop()), [camera]);

${indent(cameraHandler('setCamera(stream)', 'react'), '  ')}

  return (
    <>
      <button onClick={start}>Start camera</button>
      <div style={{ width: 400, height: 400 }}>
        <OffscreenWebGL fragmentShader={shader} textures={{ u_image: camera }} />
      </div>
    </>
  );
}`,
	},
	{
		label: 'Vue',
		lang: 'vue',
		code: `<script setup>
import { shallowRef, onUnmounted } from 'vue';
import { OffscreenWebGL } from '@offscreen-webgl/vue';

${mediaShader}

const camera = shallowRef();
onUnmounted(() => camera.value?.getTracks().forEach(track => track.stop()));

${cameraHandler('camera.value = stream')}
</script>

<template>
  <button @click="start">Start camera</button>
  <div style="${size}">
    <OffscreenWebGL :fragment-shader="shader" :textures="{ u_image: camera }" />
  </div>
</template>`,
	},
	{
		label: 'Angular',
		lang: 'ts',
		code: `import { Component, signal } from '@angular/core';
import { OffscreenWebGL } from '@offscreen-webgl/angular';

${mediaShader}

@Component({
  selector: 'app-camera',
  imports: [OffscreenWebGL],
  template: \`
    <button (click)="start($event)">Start camera</button>
    <div style="${size}">
      <offscreen-webgl-view [fragmentShader]="shader" [textures]="{ u_image: camera() }" />
    </div>
  \`,
})
export class Camera {
  readonly shader = shader;
  readonly camera = signal<MediaStream | undefined>(undefined);

${indent(cameraHandler('this.camera.set(stream)', 'angular'), '  ')}

  ngOnDestroy() {
    this.camera()?.getTracks().forEach(track => track.stop());
  }
}`,
	},
	{
		label: 'Svelte',
		lang: 'svelte',
		code: `<script>
  import { onDestroy } from 'svelte';
  import { OffscreenWebGL } from '@offscreen-webgl/svelte';

${indent(mediaShader, '  ')}

  let camera = $state();
  onDestroy(() => camera?.getTracks().forEach(track => track.stop()));

${indent(cameraHandler('camera = stream'), '  ')}
</script>

<button onclick={start}>Start camera</button>
<div style="${size}">
  <OffscreenWebGL fragmentShader={shader} textures={{ u_image: camera }} />
</div>`,
	},
	{
		label: 'Solid',
		lang: 'jsx',
		code: `import { createSignal, onCleanup } from 'solid-js';
import { OffscreenWebGL } from '@offscreen-webgl/solid';

${mediaShader}

export default function Camera() {
  const [camera, setCamera] = createSignal();
  onCleanup(() => camera()?.getTracks().forEach(track => track.stop()));

${indent(cameraHandler('setCamera(stream)'), '  ')}

  return (
    <>
      <button onClick={start}>Start camera</button>
      <div style="${size}">
        <OffscreenWebGL fragmentShader={shader} textures={{ u_image: camera() }} />
      </div>
    </>
  );
}`,
	},
	{
		label: 'Vanilla',
		lang: 'html',
		code: `<button id="start">Start camera</button>
<button id="stop">Stop camera</button>
<div style="${size}">
  <offscreen-webgl></offscreen-webgl>
</div>

<script type="module">
  ${elementImport}

${indent(mediaShader, '  ')}

  defineOffscreenWebGL();
  const view = document.querySelector('offscreen-webgl');
  view.fragmentShader = shader;
  const button = document.querySelector('#start');

${indent(cameraHandler('view.textures = { u_image: stream }'), '  ')}

  button.onclick = start;
  document.querySelector('#stop').onclick = () => {
    const camera = view.textures.u_image;
    if (!camera) return;
    camera.getTracks().forEach(track => track.stop());
    view.textures = {};
    button.disabled = false;
  };
</script>`,
	},
];

export const cameraTexture = { examples: cameraTemplates.map((example) => ({ ...example, shaderParts: [example.code] })) };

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
    vec2 center = u_mouse.x < 0.0 ? u_resolution * 0.5 : u_mouse;
    float distanceToMouse = length(gl_FragCoord.xy - center) / min(u_resolution.x, u_resolution.y);
    float radius = mix(0.14, 0.38, clamp(u_scroll, 0.0, 1.0));
    float glow = 1.0 - smoothstep(0.0, radius, distanceToMouse);
    float dot = 1.0 - smoothstep(0.016, 0.025, distanceToMouse);

    vec3 color = mix(vec3(0.035, 0.045, 0.07), vec3(0.18, 0.64, 0.94), glow);
    gl_FragColor = vec4(mix(color, vec3(0.9, 0.97, 1.0), dot), 1.0);
  }
`;
	const source = `const mouseShader = \`${shaderSlot}\`;`;
	return frameworkExamples({
		source,
		bindings: { fragmentShader: 'mouseShader', uniformStream: 'stream', refreshRate: '60' },
		preview: { fragmentShader: mouseShader, interaction: 'pointer' },
		setup: `const stream = createUniformStream({ u_mouse: [-1, -1], u_scroll: 0 });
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
	const [stream] = useState(() => createUniformStream({ u_mouse: [-1, -1], u_scroll: 0 }));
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
  uniform vec2 u_resolution;
  uniform float u_time;

  void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    float waveY = 0.5 + 0.23 * sin(uv.x * 12.5664 - u_time * 3.0);
    float line = 1.0 - smoothstep(0.005, 0.014, abs(uv.y - waveY));
    vec3 background = vec3(0.035, 0.045, 0.07);
    vec3 waveColor = vec3(0.35, 0.85, 1.0);
    gl_FragColor = vec4(mix(background, waveColor, line), 1.0);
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

const shapePass = `
  precision highp float;
  uniform vec2 u_resolution;

  float disc(vec2 uv, vec2 center, float radius) {
    return 1.0 - smoothstep(radius - 0.003, radius, distance(uv, center));
  }

  void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    float mask = disc(uv, vec2(0.29, 0.34), 0.07);
    mask += disc(uv, vec2(0.56, 0.61), 0.13);
    mask += disc(uv, vec2(0.75, 0.42), 0.05);
    gl_FragColor = vec4(vec3(mask), 1.0);
  }
`;

const tintPass = `
  precision highp float;
  uniform vec2 u_resolution;
  uniform sampler2D u_buffer0;

  void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    float mask = texture2D(u_buffer0, uv).r;
    vec3 color = mix(vec3(0.04, 0.05, 0.08), vec3(0.32, 0.78, 1.0), mask);
    gl_FragColor = vec4(color, 1.0);
  }
`;

const fadeTrail = `
  precision highp float;
  uniform vec2 u_resolution;
  uniform sampler2D u_buffer0;

  void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    float previousTrail = texture2D(u_buffer0, uv).r;
    float fadedTrail = max(previousTrail - 0.035, 0.0);
    gl_FragColor = vec4(vec3(fadedTrail), 1.0);
  }
`;

const addDot = `
  precision highp float;
  uniform vec2 u_resolution;
  uniform float u_time;
  uniform sampler2D u_buffer0;

  void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    float angle = u_time * 2.6;
    vec2 center = vec2(0.5) + 0.29 * vec2(cos(angle), sin(angle));
    float dot = 1.0 - smoothstep(0.026, 0.035, distance(uv, center));
    float trail = texture2D(u_buffer0, uv).r;
    gl_FragColor = vec4(vec3(max(trail, dot)), 1.0);
  }
`;

function multipassExample(groups: Record<string, string>[]) {
	const source = groups.flatMap((group) => Object.keys(group).map((name) => `const ${name} = \`${shaderSlot}\`;`)).join('\n\n');
	const pipeline = `[${groups.map((group) => `[${Object.keys(group).join(', ')}]`).join(', ')}]`;
	return frameworkExamples({
		source,
		bindings: { fragmentShader: pipeline },
		preview: { fragmentShader: groups.map((group) => Object.values(group)) },
		setup: `view.fragmentShader = ${pipeline};`,
		react: `import { OffscreenWebGL } from '@offscreen-webgl/react';

${source}

export default function App() {
  return (
    <div style={{ width: 400, height: 400 }}>
      <OffscreenWebGL fragmentShader={${pipeline}} />
    </div>
  );
}`,
	});
}

export const multipass = multipassExample([{ shapePass }, { tintPass }]);
export const groupedMultipass = multipassExample([{ fadeTrail, addDot }, { tintPass }]);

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
