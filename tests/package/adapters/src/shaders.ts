export const red = `#version 300 es
precision highp float;
uniform vec3 u_color;
uniform float u_gain;
out vec4 color;
void main() { color = vec4(u_color * u_gain, 1.); }`;

export const blue = `#version 300 es
precision highp float;
out vec4 color;
void main() { color = vec4(0., 0., 1., 1.); }`;

export const uniforms = { u_gain: 1 };
export const initialColor = { u_color: [1, 0, 0] } as const;
export const ready = () => document.body.setAttribute('data-adapter-ready', 'true');
export const error = (value: { kind: string }) => document.body.setAttribute('data-adapter-error', value.kind);
