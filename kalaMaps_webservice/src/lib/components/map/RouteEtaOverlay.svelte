<script lang="ts">
	import { noticeClear } from '$lib/notices/place';
	import { routeInfo, followDevice, LiveData } from '$lib/stores/shared';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import { routeLayerData } from '$lib/stores/shared';
	import { nearestCoordEta, remainingDistance, fmtDistance } from '$lib/utils/route_eta.js';

	function fmtMs(s: number | null): string {
		if (s == null || isNaN(s as number)) return '—';
		const t = Math.round(s as number);
		const sec = t % 60;
		const m = Math.floor(t / 60);
		if (t < 60) return `${t}s`;
		if (m < 60) return sec === 0 ? `${m} min` : `${m}m ${sec}s`;
		const h = Math.floor(m / 60);
		const rm = m % 60;
		return rm === 0 ? `${h}h` : `${h}h ${rm}m`;
	}

	// ── Live ETA state ────────────────────────────────────────────────────────
	let liveEtaS: number | null = null;
	let remainM: number | null = null;
	let speedHint: string = '';

	$: {
		const info = $routeInfo[0];
		const pos = $followDevice != null ? $LiveData.positions[$followDevice] : null;

		if (!info || pos?.latitude == null || !info.eta_profile) {
			liveEtaS = null;
			remainM = null;
			speedHint = '';
		} else {
			const lon = pos.longitude as number;
			const lat = pos.latitude as number;
			const speedKmh = (pos.speed ?? 0) * KNOTS_TO_KMH;

			const rawRemain = nearestCoordEta(info.coords, info.eta_profile, [lon, lat]);
			remainM = remainingDistance(info.coords, [lon, lat]);

			if (rawRemain == null) {
				liveEtaS = null;
				speedHint = '';
			} else if (speedKmh < 2) {
				// Stopped — show profile ETA unchanged
				liveEtaS = rawRemain;
				speedHint = 'Stopped';
			} else {
				// Blend current speed into near-term estimate over a 5-minute horizon
				const HORIZON_S = 300;
				const near = Math.min(rawRemain, HORIZON_S);
				const far = rawRemain - near;
				const ratio = (info.p50_speed_kmh ?? speedKmh) / speedKmh;
				liveEtaS = near * ratio + far;

				const p50 = info.p50_speed_kmh;
				speedHint =
					p50 != null && speedKmh > p50 * 1.2
						? 'Faster than avg'
						: p50 != null && speedKmh < p50 * 0.8
							? 'Slower than avg'
							: '';
			}
		}
	}

	$: visible = $routeLayerData.length > 0 && $followDevice != null && liveEtaS != null;
</script>

{#if visible}
	<div class="eta-overlay" role="status" aria-label="Live route ETA" use:noticeClear>
		<div class="eta-top">
			<div class="eta-left">
				<span class="eta-sublabel">Live ETA</span>
				<span class="eta-main">{fmtMs(liveEtaS)}</span>
			</div>
			{#if remainM != null}
				<div class="eta-right">
					<span class="remain-label">remaining</span>
					<span class="remain-value">{fmtDistance(remainM)}</span>
				</div>
			{/if}
		</div>
		{#if speedHint}
			<div class="speed-hint" class:slow={speedHint.startsWith('Slower')}>
				{speedHint}
			</div>
		{/if}
	</div>
{/if}

<style>
	.eta-overlay {
		position: absolute;
		bottom: 60px;
		right: 230px; /* left of speed gauge (200px) + 20px margin + 10px gap */
		z-index: 1100;
		background: var(--km-glass-black);
		border-radius: 12px;
		box-shadow: 0 0 15px var(--km-shadow-80);
		padding: 10px 14px;
		pointer-events: none;
		user-select: none;
	}

	@media (max-width: 1023px) {
		/* Mobile gauge is 150px wide */
		.eta-overlay {
			bottom: 72px;
			right: 175px;
		}
	}

	.eta-top {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		gap: 14px;
	}

	.eta-left {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.eta-sublabel {
		font-size: 10px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.07em;
		color: var(--km-text-faint);
	}

	.eta-main {
		font-size: 26px;
		font-weight: 700;
		color: var(--km-text-strong);
		line-height: 1;
		text-shadow: 0 0 4px var(--km-shadow-80);
	}

	.eta-right {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 1px;
		padding-bottom: 2px;
	}

	.remain-label {
		font-size: 10px;
		color: var(--km-text-faint-3);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	.remain-value {
		font-size: 14px;
		font-weight: 600;
		color: var(--km-text-4);
	}

	.speed-hint {
		margin-top: 5px;
		font-size: 11px;
		font-weight: 500;
		color: var(--km-ok-up); /* green = faster */
	}

	.speed-hint.slow {
		color: var(--km-danger); /* red = slower */
	}
</style>
