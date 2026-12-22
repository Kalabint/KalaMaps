<!--
  One drive as stacked rows on a shared time axis: speed, then each engine
  channel the device sent. Every pruned row is drawn (no averaging); a fix gap
  longer than GAP_MS (a stop's dwell beads, or no data) breaks the line.
  Hovering reads all rows at that instant; `cursor` marks an instant while the
  pointer is elsewhere. `onhover` hears each fix the pointer moves onto, `onpick`
  a press and the drag after it, as FlyByPanel's.
-->
<script module lang="ts">
	import { tripHref } from '$lib/utils/urlState';
	import type { PointRouteStats } from '$lib/stores/pointRoute';

	type Col = (number | null)[];

	/** A fix gap longer than this breaks a row's line: no data in between. */
	const GAP_MS = 120_000;

	/**
	 * Index of the time in `times` (ascending, epoch ms) nearest `ms`, the later
	 * one on a tie; -1 when none is within `within` ms (by default the chart's own
	 * gap, beyond which there is no data at `ms`).
	 */
	export function nearestIndex(times: readonly number[], ms: number, within = GAP_MS): number {
		if (!times.length) return -1;
		let lo = 0;
		let hi = times.length - 1;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (times[mid] < ms) lo = mid + 1;
			else hi = mid;
		}
		const i = lo > 0 && ms - times[lo - 1] < times[lo] - ms ? lo - 1 : lo;
		return Math.abs(times[i] - ms) <= within ? i : -1;
	}

	/** The channels a row is drawn for besides speed: what a car's OBD/CAN feed sends. */
	const ENGINE_KEYS = ['rpm', 'coolant', 'throttle', 'load', 'fuelRate', 'volts'];

	/** Whether a series carries at least one engine channel with a value; speed alone is no drive view. */
	export function hasEngineRows(series: Partial<Record<string, Col>> | null | undefined): boolean {
		return !!series && ENGINE_KEYS.some((k) => series[k]?.some((v) => v !== null));
	}

	/** One drive's columns (/api/drives/series, at most 24 h); null when the request fails. */
	export async function driveSeries(
		trip: Pick<PointRouteStats, 'serverId' | 'deviceId' | 'from' | 'to'>,
		signal?: AbortSignal
	): Promise<Partial<Record<string, Col>> | null> {
		const res = await fetch(tripHref('/api/drives/series', trip), { signal });
		return res.ok ? res.json() : null;
	}
</script>

<script lang="ts">
	import { clockAt } from '$lib/utils/dateLabels';

	let {
		series,
		cursor = null,
		onhover,
		onpick
	}: {
		series: Partial<Record<string, Col>>;
		/** An instant (epoch ms) marked while the pointer is not over the chart. */
		cursor?: number | null;
		/** The fix time under the pointer, each time it moves onto another fix; null as it leaves. */
		onhover?: (ms: number | null) => void;
		/** Press and drag: the fix time under the pointer, `start` on the press. */
		onpick?: (ms: number, start: boolean) => void;
	} = $props();

	const ROWS: { key: string; label: string; unit: string; color: string }[] = [
		{ key: 'kmh', label: 'Speed', unit: 'km/h', color: 'var(--km-primary)' },
		{ key: 'rpm', label: 'RPM', unit: 'rpm', color: 'var(--km-series-amber)' },
		{ key: 'coolant', label: 'Coolant', unit: '°C', color: 'var(--km-series-red)' },
		{ key: 'throttle', label: 'Throttle', unit: '%', color: 'var(--km-series-purple)' },
		{ key: 'load', label: 'Engine load', unit: '%', color: 'var(--km-series-teal)' },
		{ key: 'fuelRate', label: 'Fuel rate', unit: 'L/h', color: 'var(--km-series-green)' },
		{ key: 'volts', label: '12 V', unit: 'V', color: 'var(--km-series-gold)' }
	];
	const ROW_H = 58;
	const ML = 6;
	const MR = 6;

	let W = $state(600);
	let hover = $state<number | null>(null);
	let scrubbing = false;

	/** Fix times are never null (queryDriveSeries). */
	const t = $derived((series.t ?? []) as number[]);
	const t0 = $derived(t[0] ?? 0);
	const span = $derived(Math.max(1, (t[t.length - 1] ?? 0) - t0));
	const x = (ms: number) => ML + ((ms - t0) / span) * (W - ML - MR);
	/** The fix read out and marked: the pointer's, else the cursor's. Not read by `rows`. */
	const at = $derived.by(() => {
		if (hover !== null) return hover;
		const i = cursor === null ? -1 : nearestIndex(t, cursor);
		return i < 0 ? null : i;
	});

	/** Axis labels are ~LABEL_PX wide: the start or end one gives way while the cursor's would overlap it. */
	const LABEL_PX = 64;
	const nearStart = $derived(at !== null && x(t[at]) - ML < LABEL_PX);
	const nearEnd = $derived(at !== null && W - MR - x(t[at]) < LABEL_PX);

	const rows = $derived(
		ROWS.flatMap((r) => {
			const col = series[r.key];
			if (!col) return [];
			const vals = col.filter((v): v is number => v !== null);
			if (!vals.length) return [];
			const lo = Math.min(...vals);
			const hi = Math.max(...vals);
			return [{ ...r, col, lo, hi, d: path(col, lo, hi) }];
		})
	);

	function path(col: Col, lo: number, hi: number): string {
		const range = hi - lo || 1;
		let d = '';
		let prevT: number | null = null;
		for (let i = 0; i < col.length; i++) {
			const v = col[i];
			if (v === null) {
				prevT = null;
				continue;
			}
			const y = 4 + (1 - (v - lo) / range) * (ROW_H - 22);
			const cmd = prevT === null || t[i] - prevT > GAP_MS ? 'M' : 'L';
			d += `${cmd}${x(t[i]).toFixed(1)},${y.toFixed(1)}`;
			prevT = t[i];
		}
		return d;
	}

	function fmt(v: number | null | undefined, unit: string): string {
		if (v === null || v === undefined) return '–';
		const n = unit === 'V' ? v.toFixed(1) : Math.round(v).toString();
		return `${n} ${unit}`;
	}

	/** The fix under the pointer: the nearest wherever it is, a stop's gap included. */
	function fixAt(e: PointerEvent): number {
		const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
		return nearestIndex(t, t0 + ((e.clientX - r.left - ML) / (W - ML - MR)) * span, Infinity);
	}

	function onMove(e: PointerEvent): void {
		const i = fixAt(e);
		if (i === hover) return;
		hover = i;
		onhover?.(t[i]);
		if (scrubbing) onpick?.(t[i], false);
	}

	function onDown(e: PointerEvent): void {
		// No native text selection or drag-image from the row labels, with or without onpick.
		e.preventDefault();
		if (!onpick) return;
		const i = fixAt(e);
		if (i !== hover) {
			hover = i;
			onhover?.(t[i]);
		}
		scrubbing = true;
		(e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId);
		onpick(t[i], true);
	}

	function endPick(): void {
		scrubbing = false;
	}

	function onLeave(): void {
		hover = null;
		onhover?.(null);
	}
</script>

<div class="dc" bind:clientWidth={W}>
	{#if t.length < 2}
		<p class="muted">Not enough fixes to draw this drive.</p>
	{:else}
		<svg
			width={W}
			height={rows.length * ROW_H + 16}
			role="img"
			aria-label="Drive chart"
			onpointermove={onMove}
			onpointerdown={onDown}
			onpointerup={endPick}
			onpointercancel={endPick}
			onlostpointercapture={endPick}
			ondragstart={(e) => e.preventDefault()}
			onselectstart={(e) => e.preventDefault()}
			onpointerleave={onLeave}
		>
			{#each rows as r, ri (r.key)}
				<g transform="translate(0 {ri * ROW_H})">
					<line class="base" x1={ML} x2={W - MR} y1={ROW_H - 18} y2={ROW_H - 18} />
					<path d={r.d} stroke={r.color} />
					<text class="lab" x={ML} y={ROW_H - 5}>
						{r.label}
						<tspan class="val">{at === null ? '' : fmt(r.col[at], r.unit)}</tspan>
					</text>
					<text class="rng" x={W - MR} y={ROW_H - 5}>{fmt(r.lo, r.unit)} – {fmt(r.hi, r.unit)}</text
					>
				</g>
			{/each}
			{#if at !== null}
				<line class="cursor" x1={x(t[at])} x2={x(t[at])} y1="0" y2={rows.length * ROW_H} />
			{/if}
			{#if !nearStart}
				<text class="axis" x={ML} y={rows.length * ROW_H + 12}>{clockAt(t0)}</text>
			{/if}
			{#if at !== null}
				<text class="axis" x={x(t[at])} y={rows.length * ROW_H + 12} text-anchor="middle"
					>{clockAt(t[at])}</text
				>
			{/if}
			{#if !nearEnd}
				<text class="axis" x={W - MR} y={rows.length * ROW_H + 12} text-anchor="end"
					>{clockAt(t0 + span)}</text
				>
			{/if}
		</svg>
	{/if}
</div>

<style>
	.dc {
		width: 100%;
	}
	svg {
		display: block;
		touch-action: pan-y;
		user-select: none;
	}
	path {
		fill: none;
		stroke-width: 1.4;
	}
	.base {
		stroke: var(--km-bg);
	}
	.cursor {
		stroke: var(--km-text-4);
		stroke-dasharray: 2 3;
	}
	.lab {
		fill: var(--km-text-muted);
		font-size: 11px;
	}
	.val {
		fill: var(--km-text-strong);
		font-weight: 600;
	}
	.rng {
		fill: var(--km-text-faint-2);
		font-size: 11px;
		text-anchor: end;
	}
	.axis {
		fill: var(--km-text-faint-2);
		font-size: 10px;
	}
	.muted {
		color: var(--km-text-faint-2);
		font-size: 12px;
	}
</style>
