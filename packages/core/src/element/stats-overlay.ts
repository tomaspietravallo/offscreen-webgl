/** Development-only stats overlay. Only referenced behind a `process.env.NODE_ENV` check, so production builds drop it. */
import type { RendererStats } from '../renderer/renderer';
import type { RuntimeMode, Session } from '../runtime';
import type { Scope } from '../fx/scope';
import type { ViewState } from './controller';

const INTERVAL_MS = 500;

export interface StatsOverlayOptions {
	canvas: HTMLCanvasElement;
	session: Session;
	mode: () => Exclude<RuntimeMode, 'auto'> | null;
	state: () => ViewState;
}

const round = (value: number) => (value >= 10 ? value.toFixed(0) : value.toFixed(1));

const status = (state: ViewState, stats: RendererStats) =>
	state.error ? `error: ${state.error.kind}` : stats.paused ? 'paused' : state.loading ? 'loading' : state.ready ? 'ready' : 'idle';

export function format(stats: RendererStats, seconds: number, mode: string, css: DOMRect, state: ViewState): string {
	const fps = seconds > 0 ? round(stats.paints / seconds) : '–';
	const paint = stats.paints ? `${round(stats.paintMs / stats.paints)} ms (max ${round(stats.maxPaintMs)})` : '–';
	return [
		`${mode} · ${fps} fps · paint ${paint}`,
		`${stats.width}×${stats.height} px · ${Math.round(css.width)}×${Math.round(css.height)} css · ${status(state, stats)}`,
	].join('\n');
}

export function startStatsOverlay(scope: Scope, { canvas, session, mode, state }: StatsOverlayOptions): void {
	const host = canvas.parentElement;
	if (!host) return;

	const overlay = host.ownerDocument.createElement('div');
	overlay.setAttribute('data-offscreen-webgl-stats', '');
	Object.assign(overlay.style, {
		position: 'absolute',
		top: '0',
		left: '0',
		margin: '4px',
		padding: '2px 6px',
		font: '11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace',
		color: '#fff',
		background: 'rgba(0, 0, 0, 0.7)',
		borderRadius: '3px',
		whiteSpace: 'pre',
		pointerEvents: 'none',
		zIndex: '1',
	});
	host.appendChild(overlay);

	const position = host.style.position;
	if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
	scope.add(() => {
		overlay.remove();
		host.style.position = position;
	});

	let last = performance.now();
	const update = async () => {
		const result = await session.takeStats();
		if (scope.closed) return;
		const now = performance.now();
		const seconds = (now - last) / 1000;
		last = now;
		overlay.textContent =
			result._tag === 'Ok'
				? format(result.value, seconds, mode() ?? '–', canvas.getBoundingClientRect(), state())
				: `stats unavailable: ${result.error.kind}`;
	};
	const timer = setInterval(() => void update(), INTERVAL_MS);
	scope.add(() => clearInterval(timer));
	void update();
}
