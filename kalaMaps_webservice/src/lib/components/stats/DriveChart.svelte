<!--
  One drive as stacked rows on a shared time axis: speed, then each engine
  channel the device sent. Every pruned row is drawn (no averaging); a silence
  or a long stand's gap (breaksBefore) breaks the line.
  Hovering reads all rows at that instant; `cursor` marks an instant while the
  pointer is elsewhere. `onhover` hears each fix the pointer moves onto, `onpick`
  a press and the drag after it, as FlyByPanel's.
-->
<script module lang="ts">
	import { tripHref } from '$lib/utils/urlState';
	import type { PointRouteStats } from '$lib/stores/pointRoute';

	type Col = (number | null)[];

	/** A stand's rows further apart than this break a row's line: no data in between. */
	const GAP_MS = 120_000;
	/**
	 * The pruner's settle_sec and stand_kmh (pruner_core.py). A car that moves keeps
	 * a row every 8 m; one that covers no 8 m for SETTLE_MS counts as standing and
	 * keeps only the stand's edges, both under STAND_KMH.
	 */
	const SETTLE_MS = 60_000;
	const STAND_KMH = 1;

	/**
	 * For each fix, whether the line breaks before it. With the car moving at either
	 * end, rows more than SETTLE_MS and one usual spacing (the median, for trackers
	 * that send rarely) apart are a silence: the thinning leaves no such step.
	 * Between a stand's edges it does, so those break after GAP_MS only.
	 */
	export function breaksBefore(t: readonly number[], kmh: readonly (number | null)[]): boolean[] {
		const steps = t.slice(1).map((v, i) => v - t[i]);
		const usual = [...steps].sort((a, b) => a - b)[steps.length >> 1] ?? 0;
		const silence = SETTLE_MS + usual;
		const stands = (i: number) => kmh[i] !== null && (kmh[i] as number) < STAND_KMH;
		return t.map((v, i) => {
			if (i === 0) return false;
			const limit = stands(i - 1) && stands(i) ? Math.max(GAP_MS, silence) : silence;
			return v - t[i - 1] > limit;
		});
	}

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
	import { SPEED_MARK_STYLE, speedMarkLines } from '$lib/shared/speedMarks';

	let {
		series,
		speedMarks = [],
		cursor = null,
		onhover,
		onpick
	}: {
		series: Partial<Record<string, Col>>;
		/** Speeds (km/h) marked across the speed row. */
		speedMarks?: number[];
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
	/** The speed row with marks in it: taller, so that neighbouring marks keep apart. */
	const MARKED_ROW_H = 76;
	const ML = 6;

	let W = $state(600);
	let hover = $state<number | null>(null);
	let scrubbing = false;

	/** Fix times are never null (queryDriveSeries). */
	const t = $derived((series.t ?? []) as number[]);
	const t0 = $derived(t[0] ?? 0);
	const breaks = $derived(breaksBefore(t, series.kmh ?? []));
	const span = $derived(Math.max(1, (t[t.length - 1] ?? 0) - t0));
	/** Every row keeps the marks' right margin, as they share the time axis. */
	const MR = $derived(speedMarks.length ? SPEED_MARK_STYLE.margin : 6);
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

	const rows = $derived.by(() => {
		let top = 0;
		return ROWS.flatMap((r) => {
			const col = series[r.key];
			if (!col) return [];
			const vals = col.filter((v): v is number => v !== null);
			if (!vals.length) return [];
			const lo = Math.min(...vals);
			const hi = Math.max(...vals);
			const marked = r.key === 'kmh' && speedMarks.length > 0;
			const h = marked ? MARKED_ROW_H : ROW_H;
			const y = yScale(lo, hi, h);
			const marks = marked ? speedMarkLines(speedMarks, lo, hi, y) : [];
			const row = { ...r, col, lo, hi, h, top, marks, d: path(col, y) };
			top += h;
			return [row];
		});
	});
	const chartH = $derived(rows.reduce((h, r) => h + r.h, 0));

	/** A row's plot: from 4 px under its top to 18 px above its bottom, `lo` to `hi`. */
	function yScale(lo: number, hi: number, h: number): (v: number) => number {
		const range = hi - lo || 1;
		return (v) => 4 + (1 - (v - lo) / range) * (h - 22);
	}

	function path(col: Col, y: (v: number) => number): string {
		let d = '';
		let open = false;
		for (let i = 0; i < col.length; i++) {
			const v = col[i];
			if (v === null) {
				open = false;
				continue;
			}
			const cmd = !open || breaks[i] ? 'M' : 'L';
			d += `${cmd}${x(t[i]).toFixed(1)},${y(v).toFixed(1)}`;
			open = true;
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
			height={chartH + 16}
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
			{#each rows as r (r.key)}
				<g transform="translate(0 {r.top})">
					{#each r.marks as m (m.kmh)}
						<line
							class="mark"
							data-mark={m.kmh}
							x1={ML}
							x2={W - MR + SPEED_MARK_STYLE.overshoot}
							y1={m.y}
							y2={m.y}
							style:stroke="var({SPEED_MARK_STYLE.line})"
						/>
						{#if m.numbered}
							<text
								class="mark-label"
								x={W - MR + SPEED_MARK_STYLE.textX}
								y={m.y}
								style:fill="var({SPEED_MARK_STYLE.text})"
								style:font-size="{SPEED_MARK_STYLE.fontPx}px">{m.kmh}</text
							>
						{/if}
					{/each}
					<line class="base" x1={ML} x2={W - MR} y1={r.h - 18} y2={r.h - 18} />
					<path d={r.d} stroke={r.color} />
					<text class="lab" x={ML} y={r.h - 5}>
						{r.label}
						<tspan class="val">{at === null ? '' : fmt(r.col[at], r.unit)}</tspan>
					</text>
					<text class="rng" x={W - MR} y={r.h - 5}>{fmt(r.lo, r.unit)} – {fmt(r.hi, r.unit)}</text>
				</g>
			{/each}
			{#if at !== null}
				<line class="cursor" x1={x(t[at])} x2={x(t[at])} y1="0" y2={chartH} />
			{/if}
			{#if !nearStart}
				<text class="axis" x={ML} y={chartH + 12}>{clockAt(t0)}</text>
			{/if}
			{#if at !== null}
				<text class="axis" x={x(t[at])} y={chartH + 12} text-anchor="middle">{clockAt(t[at])}</text>
			{/if}
			{#if !nearEnd}
				<text class="axis" x={W - MR} y={chartH + 12} text-anchor="end">{clockAt(t0 + span)}</text>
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
	.mark-label {
		dominant-baseline: central;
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
