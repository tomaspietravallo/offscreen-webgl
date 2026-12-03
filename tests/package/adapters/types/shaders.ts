export const fragment = `#version 300 es
precision highp float;
uniform vec3 u_color;
uniform float u_gain;
out vec4 color;
void main() { color = vec4(u_color * u_gain, 1.); }`;
export const vertex = `uniform vec2 u_offset; void main() { gl_Position = vec4(u_offset, 0., 1.); }`;
export const dynamic: string = String(Math.random());
