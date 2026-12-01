const DEFAULT_VS_SHADER = `
    attribute vec4 v_position;

    void main() {
        gl_Position = v_position;
    }     
`;

const DEFAULT_FS_SHADER = `
    precision highp float;
    uniform vec2 u_resolution;

    void main() {
        vec2 uv = gl_FragCoord.xy / u_resolution;
        gl_FragColor = vec4(uv.x, uv.y, 0., 1.);
    }
`;

const DEFAULT_VS_SHADER_ES300 = `#version 300 es
    in vec4 v_position;

    void main() {
        gl_Position = v_position;
    }
`;

const DEFAULT_FS_SHADER_ES300 = `#version 300 es
    precision highp float;
    uniform vec2 u_resolution;
    out vec4 fragColor;

    void main() {
        vec2 uv = gl_FragCoord.xy / u_resolution;
        fragColor = vec4(uv.x, uv.y, 0., 1.);
    }
`;

// `#version` must come first; only whitespace and comments may precede it.
const ES300 = /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*#[ \t]*version[ \t]+300[ \t]+es\b/;

/** The default vertex shader with the same GLSL version as `fragment`. */
const defaultVertexShaderFor = (fragment: string): string => (ES300.test(fragment) ? DEFAULT_VS_SHADER_ES300 : DEFAULT_VS_SHADER);

export { DEFAULT_FS_SHADER, DEFAULT_FS_SHADER_ES300, DEFAULT_VS_SHADER, DEFAULT_VS_SHADER_ES300, defaultVertexShaderFor };
