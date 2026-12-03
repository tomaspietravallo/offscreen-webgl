const fragment = (body: string) => `precision highp float;
uniform vec2 u_resolution;
uniform float u_time;

void main() {
  vec2 p = (2.0 * gl_FragCoord.xy - u_resolution) / u_resolution.y;
  float t = u_time;
${body}
}
`;

export interface ShaderExample {
	id: string;
	title: string;
	description: string;
	source: string;
}

export const examples: readonly [ShaderExample, ...ShaderExample[]] = [
	{
		id: 'spectrum',
		title: 'Spectrum Wave',
		description: 'Three color channels trace a sine wave with slightly different phases.',
		source: fragment(`  vec3 phase = vec3(0.22, 0.0, -0.22);
  vec3 wave = p.y + 0.38 * sin(2.9 * p.x + t + phase);
  vec3 light = 0.022 / (abs(wave) + 0.025);
  gl_FragColor = vec4(light + vec3(0.02), 1.0);`),
	},
	{
		id: 'orbit',
		title: 'Orbital Rings',
		description: 'Concentric pulses travel outward through a violet and amber field.',
		source: fragment(`  float r = length(p);
  float rings = pow(0.5 + 0.5 * cos(35.0 * r - 3.0 * t), 10.0);
  vec3 ink = mix(vec3(0.51, 0.18, 0.93), vec3(1.0, 0.55, 0.18), exp(-3.0 * r));
  gl_FragColor = vec4(ink * rings * exp(-0.9 * r) + vec3(0.04, 0.02, 0.08), 1.0);`),
	},
	{
		id: 'plasma',
		title: 'Plasma',
		description: 'Layered sine fields create a shifting map of color.',
		source: fragment(`  float field = sin(3.0 * p.x + t) + sin(4.0 * p.y - t)
              + sin(5.0 * length(p + vec2(0.4, 0.2)) - 1.4 * t);
  vec3 color = 0.5 + 0.48 * cos(field + vec3(0.2, 2.3, 4.7));
  gl_FragColor = vec4(color, 1.0);`),
	},
	{
		id: 'checker',
		title: 'Perspective Grid',
		description: 'A tiled floor scrolls toward the viewer beneath a glowing horizon.',
		source: fragment(`  float depth = 1.0 / max(0.03, 0.12 - p.y);
  vec2 tile = vec2(p.x * depth * 2.0, depth * 2.0 + 2.0 * t);
  float checker = mod(floor(tile.x) + floor(tile.y), 2.0);
  float floorMask = smoothstep(0.12, 0.32, 0.24 - p.y);
  vec3 sky = vec3(0.07, 0.02, 0.14) + exp(-7.0 * abs(p.y - 0.12)) * vec3(0.65, 0.16, 0.4);
  vec3 floorColor = mix(vec3(0.08, 0.04, 0.19), vec3(0.52, 0.24, 0.86), checker);
  gl_FragColor = vec4(mix(sky, floorColor, floorMask), 1.0);`),
	},
	{
		id: 'petals',
		title: 'Polar Bloom',
		description: 'A rotating petal shape traced in polar coordinates.',
		source: fragment(`  float angle = atan(p.y, p.x) + 0.25 * t;
  float radius = 0.45 + 0.28 * cos(6.0 * angle);
  float edge = abs(length(p) - radius);
  vec3 petals = mix(vec3(0.2, 0.85, 0.62), vec3(0.94, 0.93, 0.36), radius);
  gl_FragColor = vec4(vec3(0.015, 0.05, 0.05) + petals * exp(-16.0 * edge), 1.0);`),
	},
	{
		id: 'cells',
		title: 'Voronoi Cells',
		description: 'Moving points carve an irregular mosaic into the canvas.',
		source: fragment(`  vec2 q = p * 4.0;
  vec2 cell = floor(q);
  float nearest = 10.0;
  vec2 winner = vec2(0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 offset = vec2(float(x), float(y));
      vec2 id = cell + offset;
      vec2 point = 0.5 + 0.4 * sin(t + vec2(dot(id, vec2(13.1, 7.3)), dot(id, vec2(3.7, 11.9))));
      float distanceToPoint = length(offset + point - fract(q));
      if (distanceToPoint < nearest) {
        nearest = distanceToPoint;
        winner = id;
      }
    }
  }
  vec3 color = 0.5 + 0.4 * cos(dot(winner, vec2(2.1, 5.3)) + vec3(0.0, 1.5, 3.0));
  gl_FragColor = vec4(color * (1.0 - 0.7 * nearest), 1.0);`),
	},
	{
		id: 'contours',
		title: 'Contour Map',
		description: 'Lines mark equal heights in a gently moving terrain field.',
		source: fragment(`  float terrain = 0.4 * sin(2.7 * p.x + 0.4 * t)
                + 0.3 * cos(5.2 * p.y - 1.2 * p.x)
                + 0.2 * sin(5.0 * length(p - vec2(0.6, -0.3)) - 0.6 * t);
  float lines = 1.0 - smoothstep(0.04, 0.15, abs(fract(terrain * 12.0) - 0.5));
  vec3 base = mix(vec3(0.04, 0.09, 0.18), vec3(0.1, 0.31, 0.39), terrain * 0.5 + 0.5);
  gl_FragColor = vec4(mix(base, vec3(0.36, 0.83, 0.94), lines), 1.0);`),
	},
	{
		id: 'portfolio-background',
		title: 'Spectral Waves',
		description: 'Animated background from tomaspietravallo.com, used since 2026.',
		source: `
precision highp float;

uniform float u_time;
uniform vec2 u_resolution;
const vec3 u_color = vec3(0.231, 0.510, 0.965);
const vec3 u_backgroundcolor = vec3(0.039, 0.039, 0.039);
const float u_speed = 0.3;
const float u_distortion = 0.3;
const float u_hueshift = 30.0;
const float u_intensity = 1.2;

mat3 hueRot(float a) {
  float c = cos(a), s = sin(a), t = 1.0 - c;
  return mat3(
    t*.333+c,      t*.333-s*.577, t*.333+s*.577,
    t*.333+s*.577, t*.333+c,      t*.333-s*.577,
    t*.333-s*.577, t*.333+s*.577, t*.333+c
  );
}

float colorLuma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 hueFromColor(vec3 c, vec3 fallback) {
  float m = max(max(c.r, c.g), c.b);
  if (m < 1e-5) return fallback;
  return clamp(c / m, 0.0, 1.0);
}

vec3 blendAdaptive(vec3 bg, vec3 effect, float softness) {
  float bgLum = colorLuma(bg);
  float lightBg = smoothstep(0.45, 0.95, bgLum);
  float edge = clamp(softness, 0.0, 1.0);
  vec3 additive = bg + effect;
  vec3 effectHue = hueFromColor(effect, vec3(1.0));
  vec3 tintTarget = mix(bg, effectHue, 0.9);
  vec3 tint = mix(bg, tintTarget, edge);
  return mix(additive, tint, lightBg);
}

void mainImage(out vec4 o, vec2 uv) {
  vec2 u = (uv * 2.0 - 1.0);
  u.x *= u_resolution.x / u_resolution.y;

  float time = u_time * u_speed;
  u /= 0.5 + u_distortion * dot(u, u);
  u += 0.2 * cos(time) - 7.56;

  vec3 palette[3];
  palette[0] = u_color;
  palette[1] = hueRot(radians(u_hueshift)) * u_color;
  palette[2] = hueRot(radians(-u_hueshift)) * u_color;

  vec3 col = vec3(0.0);
  float edgeField = 0.0;
  for (int i = 0; i < 3; i++) {
    vec2 uv_loop = sin(1.5 * u.yx + 2.0 * cos(u -= 0.01));
    float val = 1.0 - exp(-6.0 / exp(6.0 * length(uv_loop + sin(5.0 * uv_loop.y - 3.0 * time) / 4.0)));
    val = pow(clamp(val, 0.0, 1.0), 1.4);
    edgeField += val;
    col += val * palette[i];
  }

  vec3 bands = col * u_intensity;
  float softMask = 1.0 - exp(-0.85 * edgeField * u_intensity);
  vec3 rgb = blendAdaptive(u_backgroundcolor, bands, softMask);
  o = vec4(rgb, 1.0);
}

void main() {
  vec4 fragColor;
  mainImage(fragColor, gl_FragCoord.xy / u_resolution);
  gl_FragColor = fragColor;
}
`,
	},
];
