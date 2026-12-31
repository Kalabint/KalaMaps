<!--
  One drive as stacked rows on a shared time axis: speed, then each value of
  DRIVE_ROWS the device sent, and on request every other number. Every row is
  drawn (no averaging); a silence that ends a trip breaks the line.
  Hovering reads all rows at that instant; `cursor` marks an instant while the
  pointer is elsewhere. `onhover` hears each fix the pointer moves onto, `onpick`
  a press and the drag after it, as FlyByPanel's.
  Zoomed (chartZoom), the window is time and each row scales to the part shown.
  The time axis (timeAxis) stays at the foot of whatever scrolls the rows.
  In a box of a given height (`fit`) the rows share it, and scroll only once
  they are at their lowest.
  A click on a row's name opens that row alone over the whole room, with a value
  axis; DriveNav steps to its neighbours and back.
  The drive's alarms are marks over the speed curve, in a strip of their own, and
  a line above the rows that counts them and steps through them.
-->
<script module lang="ts">
	import { droveOn, TRIP_GAP_S } from '$lib/shared/trips';
	import { DRIVE_ROWS, type DriveSeries } from '$lib/shared/engineAttrs';
	import { tripHref } from '$lib/utils/urlState';
	import type { PointRouteStats } from '$lib/stores/pointRoute';
	import { alarmCounts, nextAlarm, type DriveAlarm } from '$lib/shared/driveAlarms';
	import { alarmLabel, alarmsText } from '$lib/utils/alarmText';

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

	/** The narrowest window a zoom reaches, ms. */
	const MIN_SPAN_MS = 20_000;
	/** Fixes this far apart, px, are marked by dots. */
	const DOT_APART_PX = 8;
	/** The lowest and highest a row goes in a box: lower, its texts would meet the line. */
	const MIN_ROW_H = 38;
	const MAX_ROW_H = 96;

	/**
	 * A row's height where `rows` of them share `room` px, the marked speed row
	 * counting a third more.
	 */
	export function rowShare(room: number, rows: number, marked: boolean): number {
		const share = Math.floor(room / (rows + (marked ? 1 / 3 : 0)));
		return Math.max(MIN_ROW_H, Math.min(MAX_ROW_H, share));
	}

	/** One row alone: the lowest it goes in a box, and its height without one. */
	const BIG_MIN_H = 120;
	const BIG_H = 320;
	const BIG_PHONE_H = 260;
	/** Its margin for the value axis: the same for every value, so that the time axis holds still. */
	const BIG_ML = 46;
	/** The strip over the speed curve that holds the alarm marks, and the line above the rows. */
	const ALARM_STRIP_H = 16;
	const ALARM_LINE_H = 28;
	/** Marks nearer than this, px, are one with a count. */
	const ALARM_APART_PX = 12;

	/** The alarms by their place on the time axis, those too near to tell apart together. */
	export function alarmGroups(
		alarms: DriveAlarm[],
		x: (ms: number) => number
	): { x: number; list: DriveAlarm[] }[] {
		const out: { x: number; list: DriveAlarm[] }[] = [];
		for (const a of alarms) {
			const px = x(a.t);
			const last = out[out.length - 1];
			if (last && px - last.x < ALARM_APART_PX) last.list.push(a);
			else out.push({ x: px, list: [a] });
		}
		return out;
	}

	/** A swipe up or down: at least this long, px, and this quick, ms. */
	const SWIPE_PX = 48;
	const SWIPE_MS = 600;

	/**
	 * 4 to 6 round values that enclose `lo` to `hi`, ascending, for a value axis;
	 * none below zero where the values have none. `whole`: the values are whole
	 * numbers, so no tick lies between two of them.
	 */
	export function valueTicks(lo: number, hi: number, whole = false): number[] {
		const span = hi > lo ? hi - lo : 1;
		for (let p = 10 ** Math.floor(Math.log10(span / 5)); ; p *= 10) {
			for (const m of [1, 2, 2.5, 5]) {
				const step = m * p;
				if (whole && !Number.isInteger(step)) continue;
				let a = Math.floor(lo / step + 1e-9);
				let b = Math.ceil(hi / step - 1e-9);
				if (b - a > 5) continue;
				for (let up = true; b - a < 3; up = !up) {
					if (up || (lo >= 0 && a <= 0)) b++;
					else a--;
				}
				return Array.from({ length: b - a + 1 }, (_, i) => +((a + i) * step).toPrecision(12));
			}
		}
	}

	/** Whether a key pressed on `target` is that control's own (a field, a list, the map). */
	function keyTaken(target: EventTarget | null): boolean {
		return (
			target instanceof Element &&
			!!target.closest(
				'input, select, textarea, canvas, [contenteditable], [role="listbox"], [role="menu"], [role="slider"], [role="dialog"]'
			)
		);
	}

	/** A touchpad pinch sends small steps with Ctrl, a wheel notch 100: both capped. */
	const ctrlZoom = (dy: number) => Math.exp(Math.max(-0.2, Math.min(0.2, dy * 0.01)));

	/** What a plain wheel over `el` scrolls; null where there is nothing to. */
	function scroller(el: Element): Element | null {
		for (let n = el.parentElement; n; n = n.parentElement) {
			if (n.scrollHeight <= n.clientHeight + 1) continue;
			const overflow = getComputedStyle(n).overflowY;
			if (overflow === 'auto' || overflow === 'scroll') return n;
			if (n === document.scrollingElement && overflow !== 'hidden') return n;
		}
		return null;
	}

	const canScroll = (el: Element) => !!scroller(el);

	/** The first index of ascending `times` at or after `ms`. */
	function firstFrom(times: readonly number[], ms: number): number {
		let lo = 0;
		let hi = times.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (times[mid] < ms) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}

	/** A drive's columns that did not load; `status` is missing where no answer came. */
	export class DriveSeriesError extends Error {
		readonly status: number | undefined;
		constructor(status?: number) {
			super(`drive series: ${status ?? 'no connection'}`);
			this.status = status;
		}
	}

	/** The line a page shows for a failed driveSeries. */
	export function driveFailText(error: unknown): string {
		const status = error instanceof DriveSeriesError ? error.status : undefined;
		const why = status === undefined ? 'no connection' : `HTTP ${status}`;
		return `The drive's values did not load (${why}).`;
	}

	/**
	 * One drive's columns (/api/drives/series, at most 24 h). Rejects with a
	 * DriveSeriesError, or as fetch does where `signal` aborted it.
	 */
	export async function driveSeries(
		trip: Pick<PointRouteStats, 'serverId' | 'deviceId' | 'from' | 'to'>,
		signal?: AbortSignal,
		more = false
	): Promise<DriveSeries> {
		const href = tripHref('/api/drives/series', trip) + (more ? '&more=1' : '');
		let res: Response | undefined;
		try {
			res = await fetch(href, { signal });
			if (res.ok) return await res.json();
		} catch (error) {
			if (signal?.aborted) throw error;
		}
		throw new DriveSeriesError(res?.status);
	}
</script>

<script lang="ts">
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { clockSecAt } from '$lib/utils/dateLabels';
	import { wheelPixels } from '$lib/utils/wheel';
	import { SPEED_MARK_STYLE, speedMarkLines } from '$lib/shared/speedMarks';
	import { chartZoom, claimPinch, clampWindow, type Win } from './chartZoom';
	import WholeButton from './WholeButton.svelte';
	import DriveNav, { type RowNav } from './DriveNav.svelte';
	import { DATE_PX, dayMarks, timeTicks } from './timeAxis';

	let {
		series,
		trip,
		speedMarks = [],
		cursor = null,
		view = $bindable(null),
		scrolls = $bindable(true),
		bar = true,
		fit = null,
		offerMore,
		openRow = $bindable(null),
		offerNav,
		onview,
		moment = null,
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
		/** The zoomed window, epoch ms; null = the whole drive. */
		view?: Win | null;
		/** Whether a plain wheel scrolls here, so that zooming takes Ctrl. */
		scrolls?: boolean;
		/** The line above the chart with "Whole drive"; false where the page has its own. */
		bar?: boolean;
		/** The height of the box the chart is in, px; null = rows of their own height. */
		fit?: number | null;
		/**
		 * Takes over the button for the other values, to place it itself: what it
		 * reads and does, null while there is none.
		 */
		offerMore?: (more: { label: string; toggle: () => void } | null) => void;
		/**
		 * The key of the row shown alone; null = all rows. A key the drive has no
		 * value for shows all rows and stays for the next drive.
		 */
		openRow?: string | null;
		/** What DriveNav shows, null with all rows; where `bar` is false, drawing it is the taker's. */
		offerNav?: (nav: RowNav | null) => void;
		/** The window each time a gesture here moves it. */
		onview?: (view: Win | null) => void;
		/** An instant a link named (epoch ms): the alarm there is picked. */
		moment?: number | null;
		/** The fix time under the pointer, each time it moves onto another fix; null as it leaves. */
		onhover?: (ms: number | null) => void;
		/** Press and drag: the fix time under the pointer, `start` on the press. */
		onpick?: (ms: number, start: boolean) => void;
	} = $props();

	const ROW_H = 58;
	/** The speed row with marks in it: taller, so that neighbouring marks keep apart. */
	const MARKED_ROW_H = 76;
	/** The button for the other values where it follows the rows (its min-height). */
	const MORE_H = 36;
	const ML = 6;

	let W = $state(600);
	let hover = $state<number | null>(null);
	let scrubbing = false;

	/** The same drive with its other values, while they are asked for. */
	let loaded = $state.raw<{ of: DriveSeries; data: DriveSeries } | null>(null);
	const shown = $derived(loaded?.of === series ? loaded.data : series);

	/** Each row the drive has a value for, with its range over the whole drive. */
	const listed = $derived.by(() => {
		const known = DRIVE_ROWS.flatMap((r) => ('label' in r ? [{ ...r, col: shown[r.key] }] : []));
		const others = Object.entries(shown.more ?? {}).map(([name, col]) => ({
			key: `more:${name}`,
			label: name,
			unit: '',
			color: 'var(--km-series-violet)',
			col
		}));
		return [...known, ...others].flatMap((r) => {
			if (!r.col) return [];
			const all = range(r.col, 0, r.col.length - 1);
			return all ? [{ ...r, col: r.col, all }] : [];
		});
	});

	/** The row shown alone. */
	const big = $derived(listed.find((r) => r.key === openRow) ?? null);

	async function loadMore(): Promise<void> {
		const of = series;
		const data = await driveSeries(trip!, undefined, true).catch(() => null);
		if (data) loaded = { of, data };
	}

	function toggleMore(): void {
		if (loaded?.of === series) loaded = null;
		else void loadMore();
	}

	// The open row is one of the other values: this drive's are asked for unprompted.
	$effect(() => {
		const name = openRow?.startsWith('more:') ? openRow.slice(5) : null;
		if (name === null || !trip || !series.others?.includes(name)) return;
		untrack(() => {
			if (loaded?.of !== series) void loadMore();
		});
	});

	const more = $derived(
		!big && trip && series.others?.length
			? {
					label: loaded?.of === series ? 'Fewer values' : `More values (${series.others.length})`,
					toggle: toggleMore
				}
			: null
	);
	$effect(() => {
		const hand = offerMore;
		if (!hand) return;
		hand(more);
		return () => hand(null);
	});

	/** Fix times are never null (queryDriveSeries). */
	const t = $derived((shown.t ?? []) as number[]);
	const t0 = $derived(t[0] ?? 0);
	const span = $derived(Math.max(1, (t[t.length - 1] ?? 0) - t0));
	/** Every row keeps the marks' right margin, as they share the time axis. */
	const MR = $derived(speedMarks.length ? SPEED_MARK_STYLE.margin : 6);
	const ml = $derived(big ? BIG_ML : ML);
	const plotW = $derived(Math.max(1, W - ml - MR));

	/** `view` inside the drive and no narrower than the zoom goes; null = the whole. */
	const zoomed = $derived.by(() => {
		if (!view) return null;
		let [a, b] = view;
		if (b - a < MIN_SPAN_MS) {
			const mid = (a + b) / 2;
			[a, b] = [mid - MIN_SPAN_MS / 2, mid + MIN_SPAN_MS / 2];
		}
		return clampWindow(a, b, t0, t0 + span);
	});
	/** The window drawn. */
	const from = $derived(zoomed ? zoomed[0] : t0);
	const to = $derived(zoomed ? zoomed[1] : t0 + span);
	const x = (ms: number) => ml + ((ms - from) / (to - from)) * plotW;
	const within = (i: number) => t[i] >= from && t[i] <= to;
	/** The fixes shown, `i0` up to but not `i1`. */
	const i0 = $derived(firstFrom(t, from));
	const i1 = $derived(firstFrom(t, to + 0.5));
	/** And one fix to each side, past the noted points, which carry their own values only. */
	const reach = $derived.by(() => {
		let a = Math.max(0, i0 - 1);
		let b = Math.min(t.length - 1, i1);
		while (a > 0 && shown.note?.[a]) a--;
		while (b < t.length - 1 && shown.note?.[b]) b++;
		return [a, b];
	});
	const dots = $derived.by(() => {
		const gaps: number[] = [];
		for (let i = i0 + 1; i < i1; i++) {
			gaps.push(t[i] - t[i - 1]);
			// More fixes than that cannot lie apart.
			if (gaps.length > (2 * plotW) / DOT_APART_PX) return false;
		}
		gaps.sort((a, b) => a - b);
		const median = gaps[gaps.length >> 1] ?? Infinity;
		return (median / (to - from)) * plotW >= DOT_APART_PX;
	});

	// ── Alarms ───────────────────────────────────────────────────────────────
	const alarms = $derived(shown.alarms ?? []);
	/** The alarm pressed or stepped to, and the one under a resting pointer. */
	let chosen = $state.raw<DriveAlarm | null>(null);
	let over = $state.raw<DriveAlarm[] | null>(null);
	const picked = $derived(
		alarms.find((a) => a.t === chosen?.t && a.alarm === chosen?.alarm) ?? null
	);

	function pick(a: DriveAlarm): void {
		chosen = a;
		hover = null;
		const width = to - from;
		if (zoomed && (a.t < from || a.t > to))
			setView(clampWindow(a.t - width / 2, a.t + width / 2, t0, t0 + span));
		onpick?.(a.t, true);
	}

	$effect(() => {
		if (moment === null) return;
		const a = alarms.find((x) => Math.abs(x.t - moment) < 1000);
		if (a) untrack(() => (chosen = a));
	});

	/** The fix read out and marked: the pointer's, else the picked alarm's or the cursor's. */
	const at = $derived.by(() => {
		if (hover !== null) return hover;
		const instant = picked?.t ?? cursor;
		const i = instant === null ? -1 : nearestIndex(t, instant);
		return i < 0 || !within(i) ? null : i;
	});
	const atShown = $derived(at !== null && within(at));

	const ticks = $derived(timeTicks(from, to, plotW));
	const days = $derived(dayMarks([t0, t0 + span], [from, to], plotW));
	/** The axis: the times, and under them the dates on a drive across midnight. */
	const axisH = $derived(days.length ? 30 : 18);
	const cursorText = $derived(atShown ? clockSecAt(t[at!]) : '');
	/** Half the plate under the cursor's time: about 6 px a character. */
	const cursorHalf = $derived(cursorText.length * 3 + 4);
	/** `px` moved so that a label `half` wide each side stays inside the chart. */
	const inside = (px: number, half: number) => Math.max(half, Math.min(W - half, px));

	/** Lowest and highest of col[a..b]; null without a value there. */
	function range(col: Col, a: number, b: number): [number, number] | null {
		let lo = Infinity;
		let hi = -Infinity;
		for (let i = a; i <= b; i++) {
			const v = col[i];
			if (v === null) continue;
			if (v < lo) lo = v;
			if (v > hi) hi = v;
		}
		return lo <= hi ? [lo, hi] : null;
	}

	const marked = (key: string) => key === 'kmh' && speedMarks.length > 0;
	/** Apart from `rows`: a box that changes by less than a pixel a row redraws nothing. */
	const share = $derived(
		fit
			? rowShare(
					fit -
						axisH -
						(more && !offerMore ? MORE_H : 0) -
						(alarms.length ? ALARM_LINE_H + ALARM_STRIP_H : 0),
					listed.length,
					listed.some((r) => marked(r.key))
				)
			: null
	);

	/** A gear or a count of satellites: whole over the whole drive, not only the window. */
	const bigWhole = $derived(!!big && big.col.every((v) => v === null || Number.isInteger(v)));

	const bigH = $derived(
		fit ? Math.max(BIG_MIN_H, Math.floor(fit - axisH)) : W < 500 ? BIG_PHONE_H : BIG_H
	);

	const rows = $derived.by(() => {
		let top = 0;
		return (big ? [big] : listed).map((r) => {
			const seen = zoomed ? range(r.col, i0, i1 - 1) : r.all;
			// Nothing inside: the line crossing the window sets the scale.
			let [lo, hi] = seen ?? range(r.col, ...(reach as [number, number])) ?? r.all;
			const tall = marked(r.key);
			let h = tall ? MARKED_ROW_H : ROW_H;
			if (share !== null) h = tall ? Math.floor((share * 4) / 3) : share;
			const strip = r.key === 'kmh' && alarms.length ? ALARM_STRIP_H : 0;
			h += strip;
			let values: number[] = [];
			let y = yScale(lo, hi, 4 + strip, h - 18);
			if (big) {
				h = bigH;
				values = valueTicks(lo, hi, bigWhole);
				[lo, hi] = [values[0], values[values.length - 1]];
				// Under the name, with room for the highest and lowest value's text.
				y = yScale(lo, hi, 38 + strip, h - 16);
			}
			const marks = tall ? speedMarkLines(speedMarks, lo, hi, y) : [];
			const extremes = big && seen ? extremesOf(r.col, seen) : [];
			const d = path(r.col, y);
			const clipH = big ? h : h - 14;
			const row = {
				...r,
				seen,
				h,
				clipH,
				top,
				marks,
				values,
				extremes,
				/** The height the alarm marks lie at; null in a row without them. */
				alarmY: strip ? (big ? 33 : 9) : null,
				y,
				d,
				dot: dotPath(r.col, y)
			};
			top += h;
			return row;
		});
	});

	/** Where the window's highest and lowest fix lie; one where they are the same. */
	function extremesOf(col: Col, [lo, hi]: [number, number]) {
		const find = (v: number) => {
			for (let i = i0; i < i1; i++) if (col[i] === v) return i;
			return -1;
		};
		const high = { i: find(hi), v: hi, above: true };
		return lo === hi ? [high] : [high, { i: find(lo), v: lo, above: false }];
	}

	// ── One row alone ────────────────────────────────────────────────────────
	const place = $derived(big ? listed.indexOf(big) : -1);
	const nav = $derived<RowNav | null>(
		big
			? {
					label: big.label,
					at: place + 1,
					of: listed.length,
					step,
					close
				}
			: null
	);
	$effect(() => {
		const hand = offerNav;
		if (!hand) return;
		hand(nav);
		return () => hand(null);
	});

	let root = $state<HTMLDivElement | null>(null);
	/** How far the rows were scrolled as one of them was opened. */
	let listTop = 0;

	async function open(key: string): Promise<void> {
		listTop = scroller(root!)?.scrollTop ?? 0;
		lit = null;
		openRow = key;
		await tick();
		root?.scrollIntoView?.({ block: 'nearest' });
	}

	/** Back to all rows, scrolled as they were, or as far as shows the row just left. */
	async function close(): Promise<void> {
		const key = openRow;
		lit = null;
		openRow = null;
		await tick();
		const box = root && scroller(root);
		if (!box) return;
		box.scrollTop = listTop;
		const row = root!.querySelector(`[data-row="${CSS.escape(key ?? '')}"]`);
		if (!row) return;
		const r = row.getBoundingClientRect();
		const page = box === document.scrollingElement;
		const top = page ? 0 : box.getBoundingClientRect().top;
		const bottom = (page ? innerHeight : box.getBoundingClientRect().bottom) - axisH;
		if (r.bottom > bottom) box.scrollTop += r.bottom - bottom;
		else if (r.top < top) box.scrollTop -= top - r.top;
	}

	/** The row `d` further down the list, round at the ends. */
	function step(d: number): void {
		const n = listed.length;
		openRow = listed[(place + d + n) % n].key;
	}

	function onKey(e: KeyboardEvent): void {
		if (!big || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
		if (keyTaken(e.target)) return;
		if (e.key === 'ArrowUp') step(-1);
		else if (e.key === 'ArrowDown') step(1);
		else if (e.key === 'Escape') void close();
		else return;
		e.preventDefault();
	}

	function onNameKey(e: KeyboardEvent, key: string): void {
		if (e.key !== 'Enter' && e.key !== ' ') return;
		e.preventDefault();
		void (big ? close() : open(key));
	}
	const chartH = $derived(rows.reduce((h, r) => h + r.h, 0));

	/** The pointer's height on screen while it is over the chart, client px. */
	let pointerY: number | null = null;
	/** The row under the pointer or finger, which stands out. */
	let lit = $state<string | null>(null);
	const litRow = $derived(rows.find((r) => r.key === lit));

	/** By height alone: the rows move under a still pointer as they scroll. */
	function light(): void {
		const y = pointerY === null || !svg ? null : pointerY - svg.getBoundingClientRect().top;
		lit = y === null ? null : (rows.find((r) => y >= r.top && y < r.top + r.h)?.key ?? null);
	}

	onMount(() => {
		// Scroll does not bubble: caught on the way down, from whatever scrolls.
		const how = { capture: true, passive: true };
		window.addEventListener('scroll', light, how);
		return () => window.removeEventListener('scroll', light, how);
	});

	/** `lo` to `hi` from `bottom` px up to `top` px under a row's top. */
	function yScale(lo: number, hi: number, top: number, bottom: number): (v: number) => number {
		const range = hi - lo || 1;
		return (v) => top + (1 - (v - lo) / range) * (bottom - top);
	}

	/**
	 * The line over the fixes in reach. Those sharing a pixel column are drawn as
	 * its first, lowest, highest and last, which looks the same and keeps every
	 * extreme.
	 */
	function path(col: Col, y: (v: number) => number): string {
		// Read once: a signal read per fix and row is what costs in a zoom.
		const times = t;
		const note = shown.note;
		const scale = plotW / (to - from);
		const left = ml - from * scale;
		let d = '';
		let open = false;
		let column = NaN;
		let first = 0;
		let low = 0;
		let high = 0;
		let last = 0;
		const emit = (i: number) => {
			// A tenth of a pixel; toFixed is the dearest part of a zoom step.
			const px = Math.round((left + times[i] * scale) * 10) / 10;
			d += `${open ? 'L' : 'M'}${px},${Math.round(y(col[i]!) * 10) / 10}`;
			open = true;
		};
		const flush = () => {
			if (Number.isNaN(column)) return;
			column = NaN;
			const [a, b] = low < high ? [low, high] : [high, low];
			emit(first);
			if (a > first) emit(a);
			if (b > a && b > first) emit(b);
			if (last > b) emit(last);
		};
		const [start, end] = reach;
		for (let i = start; i <= end; i++) {
			if (i > start && !droveOn((times[i] - times[i - 1]) / 1000)) {
				flush();
				open = false;
			}
			const v = col[i];
			if (v === null) {
				// A noted point carries its own values only: nothing is said about the rest.
				if (!note?.[i]) {
					flush();
					open = false;
				}
				continue;
			}
			const px = Math.floor(left + times[i] * scale);
			if (px !== column) {
				flush();
				column = px;
				first = low = high = last = i;
			} else {
				if (v < col[low]!) low = i;
				if (v > col[high]!) high = i;
				last = i;
			}
		}
		flush();
		return d;
	}

	/** A dot on each fix shown, once they lie far enough apart to be told apart. */
	function dotPath(col: Col, y: (v: number) => number): string {
		if (!dots) return '';
		let d = '';
		for (let i = i0; i < i1; i++) {
			const v = col[i];
			if (v !== null) d += `M${x(t[i]).toFixed(1)},${y(v).toFixed(1)}h0`;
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
	function fixAt(clientX: number): number {
		const u = (clientX - svg!.getBoundingClientRect().left - ml) / plotW;
		return nearestIndex(t, from + u * (to - from), Infinity);
	}

	function hoverOn(i: number): void {
		if (i === hover) return;
		hover = i;
		onhover?.(t[i]);
		if (scrubbing) onpick?.(t[i], false);
	}

	// ── Zoom and pan (chartZoom) ─────────────────────────────────────────────
	let svg = $state<SVGSVGElement | null>(null);
	let dragging = $state(false);

	function setView(v: Win | null): void {
		view = v;
		onview?.(v);
	}

	const zoom = chartZoom({
		plot: () => (svg ? { left: svg.getBoundingClientRect().left + ml, width: plotW } : null),
		extent: () => [t0, t0 + span],
		view: () => zoomed,
		set: setView,
		minSpan: MIN_SPAN_MS,
		scrolled: (v, u) => hoverOn(nearestIndex(t, v[0] + u * (v[1] - v[0]), Infinity))
	});

	onDestroy(() => zoom.destroy());

	/** Keeps `scrolls` right as the chart or anything around it changes size. */
	function watchScroll(node: Element) {
		const look = () => (scrolls = canScroll(node));
		const sizes = new ResizeObserver(look);
		look();
		for (let n: Element | null = node; n; n = n.parentElement) sizes.observe(n);
		return { destroy: () => sizes.disconnect() };
	}

	/** Ctrl zooms and Shift pans; a plain wheel scrolls where there is something to. */
	function onWheel(e: WheelEvent): void {
		const d = wheelPixels(e, plotW);
		if (!e.ctrlKey && !e.shiftKey) {
			if (Math.abs(d.dx) > Math.abs(d.dy)) {
				if (!zoomed) return;
			} else if (canScroll(svg!)) return;
		}
		zoom.wheel(e, e.ctrlKey ? ctrlZoom : undefined);
	}

	/**
	 * A finger down on a row alone, not yet a swipe or the cursor: neither is
	 * moved before its direction shows.
	 */
	let swipe: { id: number; x: number; y: number; t: number; vertical: boolean } | null = null;
	/** Swiping takes the vertical drag from the page, so only where nothing scrolls. */
	const swipes = $derived(!!big && !scrolls);

	function pickFrom(e: PointerEvent): void {
		const i = fixAt(e.clientX);
		if (i !== hover) {
			hover = i;
			onhover?.(t[i]);
		}
		if (!onpick) return;
		scrubbing = true;
		(e.currentTarget as SVGSVGElement).setPointerCapture?.(e.pointerId);
		onpick(t[i], true);
	}

	function onMove(e: PointerEvent): void {
		if (swipe && swipe.id === e.pointerId) {
			const dx = Math.abs(e.clientX - swipe.x);
			const dy = Math.abs(e.clientY - swipe.y);
			if (!swipe.vertical && Math.max(dx, dy) > 8) {
				if (dy > dx) swipe.vertical = true;
				else {
					swipe = null;
					pickFrom(e);
				}
			}
			if (swipe) {
				zoom.move(e);
				return;
			}
		}
		pointerY = e.clientY;
		light();
		const moved = zoom.move(e);
		if (moved) return;
		hoverOn(fixAt(e.clientX));
		if (scrubbing) zoom.edge(e.clientX);
	}

	function onDown(e: PointerEvent): void {
		// No native text selection or drag-image from the row labels, with or without onpick.
		e.preventDefault();
		pointerY = e.clientY;
		light();
		chosen = null;
		if (zoom.down(e) === 'pinch') {
			swipe = null;
			scrubbing = dragging = false;
			onLeave();
			return;
		}
		// Shift+drag pans; so does a plain mouse drag where nothing is picked. One
		// finger is always the cursor.
		if (e.shiftKey || (!onpick && e.pointerType !== 'touch')) {
			dragging = zoom.dragStart(e);
			return;
		}
		if (swipes && e.pointerType === 'touch') {
			swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, vertical: false };
			return;
		}
		if (onpick) pickFrom(e);
	}

	function endPick(e: PointerEvent): void {
		const s = swipe && swipe.id === e.pointerId ? swipe : null;
		if (s) swipe = null;
		zoom.up(e);
		scrubbing = dragging = false;
		if (!s || e.type !== 'pointerup') return;
		const dy = e.clientY - s.y;
		if (!s.vertical) {
			// A tap: the cursor, as a press elsewhere.
			pickFrom(e);
			scrubbing = false;
		} else if (Math.abs(dy) >= SWIPE_PX && e.timeStamp - s.t < SWIPE_MS) step(dy < 0 ? 1 : -1);
	}

	function onLeave(): void {
		pointerY = null;
		light();
		hover = null;
		onhover?.(null);
	}
</script>

<svelte:window onkeydown={onKey} />

<div class="dc" bind:this={root} bind:clientWidth={W}>
	{#if t.length < 2}
		<p class="muted">Not enough fixes to draw this drive.</p>
	{:else}
		{#if bar}
			<div class="bar">
				{#if nav}
					<DriveNav {...nav} />
				{/if}
				<WholeButton label="Whole drive" zoomed={!!zoomed} ctrl={scrolls} onclick={zoom.reset} />
			</div>
		{/if}
		{#if alarms.length}
			<div class="alarm-line">
				{#each alarmCounts(alarms) as [alarm, count] (alarm)}
					<button
						type="button"
						aria-pressed={picked?.alarm === alarm}
						onclick={() => {
							const a = nextAlarm(alarms, alarm, picked?.alarm === alarm ? picked.t : null);
							if (a) pick(a);
						}}>{count} × {alarmLabel(alarm)}</button
					>
				{/each}
				<!-- A page that hears the pick shows the place itself. The link keeps its place
				     while none is picked, so that the chart does not move at the first tap. -->
				{#if trip && !onpick}
					<a
						class:none={!picked}
						href={picked ? `${tripHref('/map', trip)}&at=${Math.round(picked.t)}` : undefined}
					>
						<span class="material-icons" aria-hidden="true">map</span>Map</a
					>
				{/if}
			</div>
		{/if}
		<svg
			bind:this={svg}
			class="chart"
			class:zoomed
			class:dragging
			class:swipes
			width={W}
			height={chartH}
			role="img"
			aria-label="Drive chart"
			data-view-ms={zoomed ? `${zoomed[0]},${zoomed[1]}` : null}
			use:claimPinch
			use:watchScroll
			onwheel={onWheel}
			ondblclick={zoom.reset}
			onpointermove={onMove}
			onpointerdown={onDown}
			onpointerup={endPick}
			onpointercancel={endPick}
			onlostpointercapture={(e) => e.target === e.currentTarget && endPick(e)}
			ondragstart={(e) => e.preventDefault()}
			onselectstart={(e) => e.preventDefault()}
			onpointerleave={onLeave}
		>
			{#if litRow && !big}
				<rect class="ground" y={litRow.top} width={W} height={litRow.h} rx="4" />
			{/if}
			{#each ticks as k (k.ms)}
				<line class="tick" x1={x(k.ms)} x2={x(k.ms)} y1="0" y2={chartH} />
			{/each}
			{#each rows as r (r.key)}
				<g
					data-row={r.key}
					class:lit={r.key === lit}
					class:big={!!big}
					style:--row={r.color}
					transform="translate(0 {r.top})"
				>
					{#each r.values as v (v)}
						<line class="grid" x1={ml} x2={W - MR} y1={r.y(v)} y2={r.y(v)} />
						<text class="axis value" x={ml - 6} y={r.y(v)}>{v}</text>
					{/each}
					{#each r.marks as m (m.kmh)}
						<line
							class="mark"
							data-mark={m.kmh}
							x1={ml}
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
					{#if !big}
						<line class="base" x1={ml} x2={W - MR} y1={r.h - 18} y2={r.h - 18} />
					{/if}
					<!-- Cut at the plot's sides: the fix to each side of a window lies outside it. -->
					<svg x={ml} width={plotW} height={r.clipH} viewBox="{ml} 0 {plotW} {r.clipH}">
						<path d={r.d} stroke={r.color} />
						{#if r.dot}
							<path class="dot" d={r.dot} stroke={r.color} />
						{/if}
					</svg>
					{#each r.extremes as p (p.above)}
						<circle class="extreme" cx={x(t[p.i])} cy={r.y(p.v)} r="3" fill={r.color} />
						<text class="peak" x={inside(x(t[p.i]), 22)} y={r.y(p.v) + (p.above ? -7 : 13)}
							>{fmt(p.v, '')}</text
						>
					{/each}
					{#if big && r.unit}
						<text class="axis unit" x={ml - 6} y="17">{r.unit}</text>
					{/if}
					<!-- The name opens the row alone, or closes it: its presses are not the chart's. -->
					<g
						class="name"
						role="button"
						tabindex="0"
						aria-label={big ? `All values, from ${r.label}` : `${r.label} alone`}
						onpointerdown={(e) => e.stopPropagation()}
						ondblclick={(e) => e.stopPropagation()}
						onclick={() => (big ? close() : open(r.key))}
						onkeydown={(e) => onNameKey(e, r.key)}
					>
						<rect
							x={ml - 4}
							y={big ? 0 : r.h - 19}
							width={r.label.length * 7 + 28}
							height={big ? 24 : 19}
						/>
						<text class="lab" x={ml} y={big ? 17 : r.h - 5}>
							{r.label}
							{#if big || r.key === lit}
								<tspan class="material-icons sign" aria-hidden="true"
									>{big ? 'close_fullscreen' : 'open_in_full'}</tspan
								>
							{/if}
							<tspan class="val">{at === null ? '' : fmt(r.col[at], r.unit)}</tspan>
						</text>
					</g>
					{#if (big || r.key === lit) && atShown && r.col[at!] !== null}
						<circle class="now-dot" cx={x(t[at!])} cy={r.y(r.col[at!]!)} r="4" fill={r.color} />
					{/if}
					{#if r.alarmY !== null}
						{@const one = picked && (!over || over.includes(picked)) ? [picked] : null}
						{@const open = one ?? over}
						{#each alarmGroups( alarms.filter((a) => a.t >= from && a.t <= to), x ) as g (g.list[0])}
							<g
								class="alarm"
								class:on={!!open && g.list.includes(open[0])}
								role="button"
								tabindex="0"
								aria-label="{clockSecAt(g.list[0].t)} {alarmsText(g.list)}"
								onpointerdown={(e) => e.stopPropagation()}
								ondblclick={(e) => e.stopPropagation()}
								onpointerenter={() => (over = g.list)}
								onpointerleave={() => (over = null)}
								onclick={() =>
									pick(g.list[(picked ? g.list.indexOf(picked) + 1 : 0) % g.list.length])}
								onkeydown={(e) => {
									if (e.key !== 'Enter' && e.key !== ' ') return;
									e.preventDefault();
									pick(g.list[0]);
								}}
							>
								<rect x={g.x - 11} y={r.alarmY - 11} width="22" height="22" />
								<circle cx={g.x} cy={r.alarmY} r={g.list.length > 1 ? 6.5 : 4.5} />
								{#if g.list.length > 1}
									<text class="count" x={g.x} y={r.alarmY}>{g.list.length}</text>
								{/if}
							</g>
						{/each}
						{#if open && open[0].t >= from && open[0].t <= to}
							{@const ax = x(open[0].t)}
							{@const right = ax > W / 2}
							<text class="alarm-text" class:right x={right ? ax - 10 : ax + 10} y={r.alarmY}
								>{alarmsText(open)}</text
							>
						{/if}
					{/if}
					{#if !big}
						<text class="rng" x={W - MR} y={r.h - 5}
							>{r.seen ? `${fmt(r.seen[0], r.unit)} – ${fmt(r.seen[1], r.unit)}` : '–'}</text
						>
					{/if}
				</g>
			{/each}
			{#if atShown}
				<line class="cursor" x1={x(t[at!])} x2={x(t[at!])} y1="0" y2={chartH} />
			{/if}
		</svg>
		<!-- After the rows and stuck to the foot: it covers no button, and the rows
		     scroll under it. The pointer goes through to the rows. -->
		<svg class="time-axis" width={W} height={axisH} aria-hidden="true">
			{#each ticks as k (k.ms)}
				<line class="tick" x1={x(k.ms)} x2={x(k.ms)} y1="0" y2="4" />
				<text class="axis" x={inside(x(k.ms), k.label.length * 2.8)} y="14">{k.label}</text>
			{/each}
			{#each days as d (d.ms)}
				<text class="axis day" x={Math.min(Math.max(ml, x(d.ms)), W - DATE_PX)} y="26"
					>{d.label}</text
				>
			{/each}
			{#if atShown}
				{@const cx = inside(x(t[at!]), cursorHalf)}
				<line class="cursor" x1={x(t[at!])} x2={x(t[at!])} y1="0" y2="4" />
				<rect class="plate" x={cx - cursorHalf} y="3" width={2 * cursorHalf} height="14" rx="3" />
				<text class="axis now" x={cx} y="14">{cursorText}</text>
			{/if}
		</svg>
		{#if more && !offerMore}
			<button type="button" class="more" onclick={more.toggle}>{more.label}</button>
		{/if}
	{/if}
</div>

<style>
	.dc {
		width: 100%;
	}
	.chart {
		display: block;
		touch-action: pan-y;
		user-select: none;
	}
	.chart.swipes {
		touch-action: none;
	}
	.chart.zoomed {
		cursor: grab;
	}
	.chart.dragging {
		cursor: grabbing;
	}
	path {
		fill: none;
		stroke-width: 1.4;
	}
	.dot {
		stroke-width: 4;
		stroke-linecap: round;
	}
	.bar {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 4px 8px;
		min-height: 26px;
		margin-bottom: 4px;
	}
	.bar > :global(.drive-nav) {
		margin-right: auto;
	}
	.alarm-line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0 12px;
		min-height: 28px;
		font-size: 12px;
	}
	.alarm-line button,
	.alarm-line a {
		min-height: 28px;
		padding: 0;
		background: none;
		border: none;
		color: var(--km-series-purple);
		font: inherit;
		cursor: pointer;
	}
	.alarm-line button[aria-pressed='true'] {
		font-weight: 700;
	}
	.alarm-line a {
		display: flex;
		align-items: center;
		gap: 3px;
		margin-left: auto;
		color: var(--km-accent);
		text-decoration: none;
	}
	.alarm-line a.none {
		visibility: hidden;
	}
	.alarm-line .material-icons {
		font-size: 15px;
	}
	.alarm {
		cursor: pointer;
	}
	.alarm rect {
		fill: transparent;
	}
	.alarm circle {
		fill: var(--km-series-purple);
		stroke: var(--km-surface-deep);
	}
	.alarm.on circle,
	.alarm:focus-visible circle {
		stroke: var(--km-text-strong);
		stroke-width: 1.5;
	}
	.alarm:focus:not(:focus-visible) {
		outline: none;
	}
	.count {
		fill: var(--km-surface-deep);
		font-size: 9px;
		font-weight: 700;
		text-anchor: middle;
		dominant-baseline: central;
		pointer-events: none;
	}
	.alarm-text {
		fill: var(--km-text-strong);
		font-size: 11px;
		font-weight: 600;
		dominant-baseline: central;
		paint-order: stroke;
		stroke: var(--km-surface-deep);
		stroke-width: 3px;
		pointer-events: none;
	}
	.alarm-text.right {
		text-anchor: end;
	}
	.name {
		cursor: pointer;
	}
	.name rect {
		fill: transparent;
	}
	.name:focus-visible rect {
		stroke: var(--km-accent);
	}
	.name:focus:not(:focus-visible) {
		outline: none;
	}
	.lab .sign {
		font-size: 12px;
		font-weight: 400;
	}
	.grid {
		stroke: var(--km-line-soft);
	}
	.axis.value,
	.axis.unit {
		text-anchor: end;
		dominant-baseline: central;
	}
	.axis.unit {
		dominant-baseline: auto;
		font-weight: 600;
	}
	.peak {
		fill: var(--km-text-strong);
		font-size: 11px;
		font-weight: 600;
		text-anchor: middle;
		paint-order: stroke;
		stroke: var(--km-surface-deep);
		stroke-width: 3px;
	}
	.extreme {
		stroke: var(--km-text-strong);
	}
	.big path:not(.dot) {
		stroke-width: 2;
	}
	.ground {
		fill: var(--km-surface);
	}
	.lit path:not(.dot) {
		stroke-width: 2.4;
	}
	.now-dot {
		stroke: var(--km-text-strong);
		stroke-width: 1.5;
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
	/* The cursor and its dot lie under the pointer: a press goes to what is below. */
	.cursor,
	.now-dot {
		pointer-events: none;
	}
	.lab {
		fill: var(--km-text-muted);
		font-size: 11px;
	}
	.val {
		fill: var(--km-text-strong);
		font-weight: 600;
	}
	/* Toward the text colour, so that every row's colour reads on the ground. */
	.big .lab,
	.big .val,
	.lit .lab,
	.lit .val {
		fill: color-mix(in srgb, var(--row) 80%, var(--km-text-strong));
		font-size: 14px;
		font-weight: 700;
	}
	.rng {
		fill: var(--km-text-faint-2);
		font-size: 11px;
		text-anchor: end;
	}
	.tick {
		stroke: var(--km-line-soft);
	}
	/* On the surface of the dock and of the Drives page, which the rows pass under. */
	.time-axis {
		display: block;
		position: sticky;
		bottom: 0;
		z-index: 1;
		background: var(--km-surface-deep);
		pointer-events: none;
		user-select: none;
	}
	.axis {
		fill: var(--km-text-faint-2);
		font-size: 10px;
		text-anchor: middle;
	}
	.axis.day {
		text-anchor: start;
		font-weight: 600;
	}
	.plate {
		fill: var(--km-surface-raised);
	}
	.axis.now {
		fill: var(--km-text-strong);
		font-weight: 600;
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
