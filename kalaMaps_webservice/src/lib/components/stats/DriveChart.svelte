<!--
  One drive as stacked rows on a shared time axis: speed, then each value of
  DRIVE_ROWS the device sent, and on request every other number. Every row is
  drawn (no averaging); a silence that ends a trip breaks the line.
  Hovering reads all rows at that instant; `cursor` marks an instant while the
  pointer is elsewhere. `onhover` hears each fix the pointer moves onto, `onpick`
  a press and the drag after it, as FlyByPanel's.
-->
<script module lang="ts">
	import { droveOn, TRIP_GAP_S } from '$lib/shared/trips';
	import { DRIVE_ROWS, type DriveSeries } from '$lib/shared/engineAttrs';
	import { tripHref } from '$lib/utils/urlState';
	import type { PointRouteStats } from '$lib/stores/pointRoute';

	type Col = (number | null)[];

	/**
	 * Index of the time in `times` (ascending, epoch ms) nearest `ms`, the later
	 * one on a tie; -1 when none is within `within` ms (by default a trip's gap,
	 * beyond which there is no data at `ms`).
	 */
	export function nearestIndex(
		times: readonly number[],
		ms: number,
		within = TRIP_GAP_S * 1000
	): number {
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

	/** The rows drawn besides speed. */
	const VALUE_KEYS = DRIVE_ROWS.flatMap((r) => ('label' in r && r.key !== 'kmh' ? [r.key] : []));

	/** Whether a series carries at least one of them with a value; speed alone is no drive view. */
	export function hasDriveRows(series: DriveSeries | null | undefined): boolean {
		return !!series && VALUE_KEYS.some((k) => series[k]?.some((v) => v !== null));
	}

	/** One drive's columns (/api/drives/series, at most 24 h); null when the request fails. */
	export async function driveSeries(
		trip: Pick<PointRouteStats, 'serverId' | 'deviceId' | 'from' | 'to'>,
		signal?: AbortSignal,
		more = false
	): Promise<DriveSeries | null> {
		const href = tripHref('/api/drives/series', trip) + (more ? '&more=1' : '');
		const res = await fetch(href, { signal });
		return res.ok ? res.json() : null;
	}
</script>

<script lang="ts">
	import { clockAt } from '$lib/utils/dateLabels';
	import { SPEED_MARK_STYLE, speedMarkLines } from '$lib/shared/speedMarks';

	let {
		series,
		trip,
		speedMarks = [],
		cursor = null,
		onhover,
		onpick
	}: {
		series: DriveSeries;
		/** The drive of `series`; without it the other values are not offered. */
		trip?: Parameters<typeof driveSeries>[0] | null;
		/** Speeds (km/h) marked across the speed row. */
		speedMarks?: number[];
		/** An instant (epoch ms) marked while the pointer is not over the chart. */
		cursor?: number | null;
		/** The fix time under the pointer, each time it moves onto another fix; null as it leaves. */
		onhover?: (ms: number | null) => void;
		/** Press and drag: the fix time under the pointer, `start` on the press. */
		onpick?: (ms: number, start: boolean) => void;
	} = $props();

	const ROW_H = 58;
	/** The speed row with marks in it: taller, so that neighbouring marks keep apart. */
	const MARKED_ROW_H = 76;
	const ML = 6;

	let W = $state(600);
	let hover = $state<number | null>(null);
	let scrubbing = false;

	/** The same drive with its other values, while they are asked for. */
	let loaded = $state.raw<{ of: DriveSeries; data: DriveSeries } | null>(null);
	const shown = $derived(loaded?.of === series ? loaded.data : series);

	async function toggleMore(): Promise<void> {
		if (loaded?.of === series) {
			loaded = null;
			return;
		}
		const of = series;
		const data = await driveSeries(trip!, undefined, true).catch(() => null);
		if (data) loaded = { of, data };
	}

	/** Fix times are never null (queryDriveSeries). */
	const t = $derived((shown.t ?? []) as number[]);
	const t0 = $derived(t[0] ?? 0);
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
		const listed = DRIVE_ROWS.flatMap((r) => ('label' in r ? [{ ...r, col: shown[r.key] }] : []));
		const others = Object.entries(shown.more ?? {}).map(([name, col]) => ({
			key: `more:${name}`,
			label: name,
			unit: '',
			color: 'var(--km-series-violet)',
			col
		}));
		return [...listed, ...others].flatMap((r) => {
			const col = r.col;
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
			if (open && !droveOn((t[i] - t[i - 1]) / 1000)) open = false;
			const v = col[i];
			if (v === null) {
				// A noted point carries its own values only: nothing is said about the rest.
				if (!shown.note?.[i]) open = false;
				continue;
			}
			d += `${open ? 'L' : 'M'}${x(t[i]).toFixed(1)},${y(v).toFixed(1)}`;
			open = true;
		}
		return d;
	}

	function fmt(v: number | null | undefined, unit: string): string {
		if (v === null || v === undefined) return '–';
		if (!unit) return String(Number(v.toFixed(2)));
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
		{#if trip && series.others?.length}
			<button type="button" class="more" onclick={toggleMore}>
				{loaded?.of === series ? 'Fewer values' : `More values (${series.others.length})`}
			</button>
		{/if}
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
	.more {
		display: block;
		min-height: 36px;
		padding: 0 6px;
		background: none;
		border: none;
		color: var(--km-text-muted);
		font-size: 12px;
		text-decoration: underline;
		cursor: pointer;
	}
	.muted {
		color: var(--km-text-faint-2);
		font-size: 12px;
	}
</style>
