import { describe, expect, it, vi } from 'vitest';
import { createRuntime, DEFAULT_VS_SHADER, type RuntimeMode } from '../../packages/core/src';
import { getOrThrow } from '../../packages/core/src/fx/result';
import { unwrap } from './helpers';

const green = 'precision highp float; void main() { gl_FragColor = vec4(0., 1., 0., 1.); }';
const brightRed = 'precision highp float; void main() { gl_FragColor = vec4(3., 0., 0., 1.); }';
const copyPass = `precision highp float;
uniform highp sampler2D u_buffer0;
void main() { gl_FragColor = texture2D(u_buffer0, vec2(.5)); }`;

const hdrSettings = { colorSpace: 'display-p3', colorType: 'float16', toneMapping: { mode: 'extended' } } as const;
const hdrReadback = { colorSpace: 'display-p3', pixelFormat: 'rgba-float16' } as const;

describe.each<Exclude<RuntimeMode, 'auto'>>(['worker', 'main-thread'])('color output (%s)', (mode) => {
	it('preserves Display P3 colors on the presentation canvas', async () => {
		const runtime = createRuntime({ mode, colorSpace: 'display-p3' });
		const canvas = document.body.appendChild(document.createElement('canvas'));
		const session = getOrThrow(runtime.connect(canvas));
		const copy = document.createElement('canvas').getContext('2d', { colorSpace: 'display-p3' })!;
		try {
			await unwrap(session.setVertexShader(DEFAULT_VS_SHADER));
			await unwrap(session.setFragmentShaders([green]));
			await unwrap(session.setupWholeScreenQuad());
			await unwrap(session.resize(4, 4));
			await vi.waitFor(() => {
				copy.drawImage(canvas, 0, 0);
				const { data } = copy.getImageData(0, 0, 1, 1, { colorSpace: 'display-p3' });
				expect(Array.from(data)).toEqual([0, 255, 0, 255]);
			});
		} finally {
			await session.destroy();
			canvas.remove();
		}
	});

	it('preserves HDR values through multiple passes and resizing when supported', async () => {
		const runtime = createRuntime({ mode, colorSpace: 'display-p3', hdr: true });
		const canvas = document.body.appendChild(document.createElement('canvas'));
		const session = getOrThrow(runtime.connect(canvas));
		const copy = document.createElement('canvas').getContext('2d', hdrSettings)!;
		const settings = copy.getContextAttributes() as typeof hdrSettings;
		try {
			if (settings.toneMapping?.mode !== 'extended' || settings.colorType !== 'float16') {
				const unsupported = { _tag: 'Err', error: { kind: 'unsupported' } };
				await expect(session.setVertexShader(DEFAULT_VS_SHADER)).resolves.toMatchObject(unsupported);
				const retry = getOrThrow(runtime.connect(canvas));
				try {
					await expect(retry.setVertexShader(DEFAULT_VS_SHADER)).resolves.toMatchObject(unsupported);
				} finally {
					await retry.destroy();
				}
				return;
			}
			await unwrap(session.setVertexShader(DEFAULT_VS_SHADER));
			await unwrap(session.setFragmentShaderGroups([[brightRed], [copyPass]]));
			await unwrap(session.setupWholeScreenQuad());
			for (const size of [4, 8]) {
				await unwrap(session.resize(size, size));
				await vi.waitFor(() => {
					expect([canvas.width, canvas.height]).toEqual([size, size]);
					copy.drawImage(canvas, 0, 0);
					const { data } = copy.getImageData(size - 1, size - 1, 1, 1, hdrReadback);
					expect(data[0]).toBeCloseTo(3);
					expect(data[3]).toBe(1);
				});
			}
		} finally {
			await session.destroy();
			canvas.remove();
		}
	});
});
