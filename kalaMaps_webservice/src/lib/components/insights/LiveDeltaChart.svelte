<!--
  The live drive along distance, three rows on one km axis. The device stands in
  the middle and the road glides under it, as in Route analysis: driven to the
  left, expected to the right. The rows: speed over the
  heat of the speeds driven on each stretch (Route analysis's) with the usual
  moving speed (median), the running delta with its
  projection over the stretch ahead, and the clock against the device's groove as a spectrum: per anchor,
  the density of its past traversals' clocks around the groove's median (the
  centre line), today's offset from it as a line over it, dashed ahead at its
  value now; later is up. The stretch ahead (the prediction) is shaded; the device is
  the vertical line. Hovering tells where and when: a tooltip with the time there,
  and hoverKm for the map.

  A mouse's line stays under the pointer. A finger has no hover: a tap or a
  sideways drag leaves the line at a place on the road, which it goes with until
  the column scrolls, a press lands elsewhere, a second tap on it, or the place
  leaves the plot.

  What slides is drawn once around a reference km, a margin beyond the window,
  and a frame only moves it; it is redrawn when the window leaves the margin, or
  when the data, the span or the size change.

  With `fill` the chart takes the height left in its flex column and the rows
  share it, down to a minimum each; below that the column scrolls. Without a
  groove the clock row is only its note.
-->
<script module lang="ts">
	/** A span of the corridor and its usual moving speed: p10, median, p90. */
	export interface Band {
		km0: number;
		km1: number;
		lo: number;
		mid: number;
		hi: number;
	}
	/** The groove at one anchor: its median and IQR, and each member's clock (s after its centre minute). */
	export interface RiverPoint {
		km: number;
		q1: number;
		mid: number;
		q3: number;
		vals: number[];
	}
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import {
		ANCHOR,
		FOLLOW_SPAN_KM,
		TICK_MIN_PX,
		TICK_STEPS_KM,
		WHEEL_ZOOM,
		drawStripWindow,
		speedStrip,
		windowFor,
		zoomedSpan,
		type Corridor
	} from '$lib/components/insights/flyby';
	import { tipLeft } from '$lib/components/insights/routeChart';
	import { kde } from '$lib/utils/liveGroove';
	import {
		clock,
		mmss,
		projectionPoints,
		whenAt,
		type Outlook,
		type TrailFix
	} from '$lib/utils/liveDelta';
	import { wheelPixels } from '$lib/utils/wheel';
	import { brightMode, cssColour, themeVersion } from '$lib/theme';
	import type { Playback } from '$lib/utils/flybyPlayback';

	let {
		corridor = null,
		speedBand,
		speed,
		delta,
		trail = [],
		outlook = null,
		hoverKm = $bindable(null),
		positionKm,
		aheadFromKm,
		routeKm,
		originKm = 0,
		playback = null,
		river = [],
		riverToday = [],
		riverLabel = '',
		riverNote = null,
		fill = false
	}: {
		/** The priced corridor on this axis: its heat and its speed scale fill the speed row. */
		corridor?: Corridor | null;
		speedBand: Band[];
		/** The device's own speed at each fix, km along the corridor. */
		speed: { km: number; v: number }[];
		/** Running delta, s, at the end of each piece on this corridor. */
		delta: { km: number; v: number }[];
		/** The device's fixes: the times of the places behind. */
		trail?: readonly TrailFix[];
		/** The stretch ahead as priced; null without a prediction. */
		outlook?: Outlook | null;
		/** The km under the pointer, for the map; null without a pointer. */
		hoverKm?: number | null;
		/** The newest fix's x on the distance axis: the readout's km; the window itself follows `playback`. */
		positionKm: number | null;
		aheadFromKm: number | null;
		/** Length of the km axis, from `originKm`. */
		routeKm: number;
		/** Axis km where the km axis starts. */
		originKm?: number;
		/**
		 * The live cursor's sampler: the window and the speed dot follow it every
		 * animation frame. Null: the window stands at positionKm.
		 */
		playback?: Playback | null;
		/** The groove along the drive; empty without one. */
		river?: RiverPoint[];
		/** Today's clock, s after the groove's centre minute. */
		riverToday?: { km: number; v: number }[];
		riverLabel?: string;
		/** Shown in the clock row instead of a river: why there is none. */
		riverNote?: string | null;
		/** Take the height of the slot, as FlyByPanel's `fill`. */
		fill?: boolean;
	} = $props();

	const ML = 40;
	const MR = 8;
	/** Row heights: `h` unless `fill` shares out another height, never under `min`. */
	const ROWS: readonly { key: string; label: string; h: number; min: number }[] = [
		{ key: 'speed', label: 'km/h', h: 72, min: 48 },
		{ key: 'delta', label: 'Δ s', h: 46, min: 32 },
		{ key: 'clock', label: 'clock', h: 96, min: 56 }
	];
	const GAP = 4;
	const AXIS = 18;
	/** Room above the clock row for its legend, so the legend never covers the trace. */
	const CLOCK_HEAD = 13;
	/** The clock row without a groove: its note. */
	const NOTE_H = 14;

	/** Drawn beyond each side of the window, in spans. */
	const MARGIN = 0.5;
	/** The window moves this far from the reference km, in spans, before a redraw. */
	const DRIFT = 0.4;
	/** A resting pointer's km leaves the component at most this often, ms. */
	const HOVER_MS = 100;
	/** A finger that has moved no further than this is still a tap, px. */
	const TAP_SLOP = 8;
	/** A tap this close to the standing line takes it away, px. */
	const SAME_PX = 16;

	const uid = $props.id();
	let W = $state(600);
	let spanKm = $state(FOLLOW_SPAN_KM);
	/** The km the sliding layers are drawn around. */
	let refKm = $state<number | null>(null);

	// Without a position there is no window to follow: the whole axis is shown.
	const span = $derived(positionKm === null ? Math.max(routeKm, 1e-6) : spanKm);
	const home = $derived(positionKm ?? originKm + routeKm * ANCHOR);
	const ref = $derived(positionKm === null ? home : (refKm ?? positionKm));
	const plotW = $derived(Math.max(1, W - ML - MR));
	const midX = $derived(ML + plotW * ANCHOR);
	const pxPerKm = $derived(plotW / span);
	const windowAt = (km: number) => windowFor(km, 'follow', [], routeKm, span, ANCHOR);
	/** The km drawn: the window around `ref` and a margin. */
	const lo = $derived(windowAt(ref)[0] - MARGIN * span);
	const hi = $derived(windowAt(ref)[1] + MARGIN * span);
	/** Where a km is drawn while the window stands at `ref`. */
	const x = (km: number) => midX + (km - ref) * pxPerKm;

	/** The height `fill` gives the plot; 0 until measured. */
	let slotH = $state(0);
	const rows = $derived(river.length ? ROWS : ROWS.slice(0, 2));
	/** What is not shared between the rows: gaps, the axis, the clock row's head or note. */
	const fixedH = $derived(
		AXIS + rows.length * GAP + (river.length ? CLOCK_HEAD : riverNote ? NOTE_H + GAP : 0)
	);
	const minH = $derived(rows.reduce((s, r) => s + r.min, fixedH));
	const usualH = $derived(rows.reduce((s, r) => s + r.h, fixedH));
	/** The svg's height. */
	const H = $derived(fill && slotH ? Math.max(minH, slotH) : usualH);
	/** Each row from its minimum, in the proportion that gives `h` at the usual height. */
	const rowH = $derived.by(() => {
		const share = (H - minH) / (usualH - minH);
		const out: number[] = rows.map((r) => r.min + (r.h - r.min) * share);
		if (!river.length) out.push(riverNote ? NOTE_H : 0);
		return out;
	});
	const top = (i: number) =>
		rowH.slice(0, i).reduce((s, h) => s + h + GAP, 0) + (i >= 2 && river.length ? CLOCK_HEAD : 0);

	/** The points from `lo` to `hi` and one beyond each end, so lines reach the edges. */
	function visible<T extends { km: number }>(pts: readonly T[]): T[] {
		return pts.filter((p, k) => (pts[k + 1] ?? p).km >= lo && (pts[k - 1] ?? p).km <= hi);
	}

	function extent(vals: number[], pad: number, floor: [number, number]): [number, number] {
		let lo = floor[0];
		let hi = floor[1];
		for (const v of vals)
			if (Number.isFinite(v)) {
				lo = Math.min(lo, v);
				hi = Math.max(hi, v);
			}
		const span = hi - lo || 1;
		return [lo - span * pad, hi + span * pad];
	}

	/** By identity: a fix that leaves the corridor alone bakes nothing again. */
	const heat = $derived(corridor);
	const strip = $derived(heat ? speedStrip(heat, $brightMode) : null);
	let heatEl: HTMLCanvasElement | undefined = $state();
	/** The heat over `lo` to `hi`, drawn once; a frame only moves the canvas. */
	$effect(() => {
		const el = heatEl;
		if (!el) return;
		const w = (hi - lo) * pxPerKm;
		const h = rowH[0];
		const dpr = window.devicePixelRatio || 1;
		el.width = Math.round(w * dpr);
		el.height = Math.round(h * dpr);
		el.style.width = `${w}px`;
		el.style.height = `${h}px`;
		el.style.left = `${x(lo) - ML}px`;
		const ctx = el.getContext('2d');
		if (!ctx || !heat || !strip) return;
		ctx.scale(dpr, dpr);
		const org = heat.originKm ?? 0;
		const { grid, routeKm: km } = heat;
		drawStripWindow(ctx, strip, grid, km / grid.nCols, [lo - org, hi - org], [0, 0, w, h]);
	});

	const projected = $derived(outlook ? projectionPoints(outlook) : []);

	// The scales are over all the data, not the window, and rounded outwards, so
	// that they do not move with every fix.
	const speedDom = $derived.by((): [number, number] => {
		if (heat) return [0, heat.topKmh];
		const [, hiV] = extent(
			[...speedBand.map((b) => b.hi), ...speed.map((p) => p.v)],
			0.05,
			[0, 30]
		);
		return [0, Math.ceil(hiV / 20) * 20];
	});
	const deltaStep = (v: number) => (Math.abs(v) > 300 ? 60 : Math.abs(v) > 50 ? 10 : 5);
	const deltaDom = $derived.by((): [number, number] => {
		const [a, b] = extent(
			[...delta, ...projected].map((p) => p.v),
			0.1,
			[-5, 5]
		);
		return [
			Math.floor(a / deltaStep(a)) * deltaStep(a),
			Math.ceil(b / deltaStep(b)) * deltaStep(b)
		];
	});

	/** A river value at `km`, linear between its points; null outside them. */
	function riverAt(km: number, key: 'q1' | 'q3' | 'mid'): number | null {
		for (let k = 1; k < river.length; k++) {
			const a = river[k - 1];
			const b = river[k];
			if (km >= a.km && km <= b.km)
				return b.km > a.km ? a[key] + ((b[key] - a[key]) * (km - a.km)) / (b.km - a.km) : b[key];
		}
		return river.length === 1 && Math.abs(river[0].km - km) < 1e-6 ? river[0][key] : null;
	}

	/** Today's offset from the groove's median where the groove has one, s; later is +. */
	const todayOff = $derived(
		riverToday.flatMap((p) => {
			const m = riverAt(p.km, 'mid');
			return m === null ? [] : [{ km: p.km, v: p.v - m }];
		})
	);
	/** Half the clock row's span, s: today's farthest offset and the members' p90 of theirs. */
	const clockSpan = $derived.by(() => {
		let span = 60;
		for (const p of todayOff) span = Math.max(span, Math.abs(p.v) * 1.15);
		for (const r of river) {
			const d = r.vals.map((v) => Math.abs(v - r.mid)).sort((a, b) => a - b);
			if (d.length) span = Math.max(span, d[Math.floor(0.9 * (d.length - 1))]);
		}
		return Math.ceil(span / 30) * 30;
	});
	const clockDom = $derived([-clockSpan, clockSpan] as [number, number]);

	/** Vertical cells per anchor column of the spectrum. */
	const SPECTRUM_BINS = 48;
	/**
	 * The spectrum: one column per anchor, half way to each neighbour (at most
	 * 100 m), cells coloured by the members' clock density there around the
	 * median, scaled to the densest cell of the drive.
	 */
	const columns = $derived.by(() => {
		const ys = Array.from(
			{ length: SPECTRUM_BINS },
			(_, b) => clockSpan - ((b + 0.5) * 2 * clockSpan) / SPECTRUM_BINS
		);
		return river.map((r, k) => {
			const prev = river[k - 1]?.km;
			const next = river[k + 1]?.km;
			const half = (o: number | undefined) =>
				o === undefined ? 0.1 : Math.abs(r.km - o) > 0.5 ? 0.1 : Math.abs(r.km - o) / 2;
			return {
				km0: r.km - half(prev ?? next),
				km1: r.km + half(next ?? prev),
				dens: kde(
					r.vals.map((v) => v - r.mid),
					ys
				)
			};
		});
	});
	const spectrum = $derived.by(() => {
		const h = rowH[2] / SPECTRUM_BINS;
		let max = 0;
		for (const c of columns) for (const d of c.dens) max = Math.max(max, d);
		const out: { x: number; y: number; w: number; h: number; fill: string }[] = [];
		for (const c of columns) {
			if (c.km1 < lo || c.km0 > hi) continue;
			c.dens.forEach((d, b) => {
				const t = max > 0 ? d / max : 0;
				if (t >= 0.04)
					out.push({
						x: x(c.km0),
						y: top(2) + b * h,
						w: Math.max(1, x(c.km1) - x(c.km0)),
						h,
						fill: spectrumColor(t)
					});
			});
		}
		return out;
	});

	/** Where the density scale's steps sit, 0..1; theme.css colours them per mode. */
	const DENSITY_STEPS = [
		[0, '--km-density-none'],
		[0.3, '--km-density-low'],
		[0.45, '--km-density-mid'],
		[0.75, '--km-density-high'],
		[1, '--km-density-peak']
	] as const;

	/** The steps as numbers, read again when the mode changes. */
	const densityStops = $derived.by(() => {
		void $themeVersion;
		let read: number[][] | null = null;
		return () =>
			(read ??= DENSITY_STEPS.map(([at, name]) => {
				const [r = 0, g = 0, b = 0, a = 1] = (cssColour(name).match(/[\d.]+/g) ?? []).map(Number);
				return [at, r, g, b, a];
			}));
	});

	/** Density 0..1 → colour, as an SDR waterfall: linear between the steps around it. */
	function spectrumColor(t: number): string {
		const stops = densityStops();
		let k = 1;
		while (k < stops.length - 1 && stops[k][0] < t) k++;
		const [t0, r0, g0, b0, a0] = stops[k - 1];
		const [t1, r1, g1, b1, a1] = stops[k];
		const f = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
		const m = (u: number, v: number) => u + (v - u) * f;
		// theme-lint: data colour (river density scale, mixed from the tokens)
		return `rgba(${Math.round(m(r0, r1))},${Math.round(m(g0, g1))},${Math.round(m(b0, b1))},${m(a0, a1).toFixed(2)})`;
	}

	/**
	 * Today's offset in three paths by where each step ends: above the IQR (late),
	 * below it (early), inside it.
	 */
	const todayPaths = $derived.by(() => {
		const out = { in: '', late: '', early: '' };
		const pts = visible(todayOff);
		for (let k = 1; k < pts.length; k++) {
			const a = pts[k - 1];
			const b = pts[k];
			if (b.km - a.km > 0.5) continue;
			const m = riverAt(b.km, 'mid')!;
			const q1 = riverAt(b.km, 'q1')! - m;
			const q3 = riverAt(b.km, 'q3')! - m;
			const side = b.v > q3 ? 'late' : b.v < q1 ? 'early' : 'in';
			out[side] +=
				`M${x(a.km).toFixed(1)},${yIn(2, clockDom, a.v).toFixed(1)}L${x(b.km).toFixed(1)},${yIn(2, clockDom, b.v).toFixed(1)}`;
		}
		return out;
	});

	/** Ahead, today's offset as it is now, to where the groove ends. */
	const todayAhead = $derived.by(() => {
		const now = todayOff.at(-1);
		const end = river.at(-1)?.km;
		if (!now || end === undefined || positionKm === null || !(end > positionKm)) return '';
		const y = yIn(2, clockDom, now.v).toFixed(1);
		// From behind the car: the window trails the newest fix.
		return `M${x(Math.min(now.km, positionKm)).toFixed(1)},${y}L${x(end).toFixed(1)},${y}`;
	});

	function yIn(i: number, dom: [number, number], v: number): number {
		const h = rowH[i];
		const c = Math.max(dom[0], Math.min(dom[1], v));
		return top(i) + h - ((c - dom[0]) / (dom[1] - dom[0])) * h;
	}

	/** The usual speed's line; broken over a gap of more than 50 m. */
	function midPath(bands: Band[], i: number, dom: [number, number]): string {
		let d = '';
		let prev: Band | null = null;
		for (const b of bands) {
			const cmd = !prev || b.km0 - prev.km1 > 0.05 ? 'M' : 'L';
			d += `${cmd}${x((b.km0 + b.km1) / 2).toFixed(1)},${yIn(i, dom, b.mid).toFixed(1)}`;
			prev = b;
		}
		return d;
	}

	function linePath(
		pts: { km: number; v: number }[],
		i: number,
		dom: [number, number],
		gapKm = 0.3
	): string {
		let d = '';
		let prev: number | null = null;
		for (const p of pts) {
			d += `${prev === null || p.km - prev > gapKm ? 'M' : 'L'}${x(p.km).toFixed(1)},${yIn(i, dom, p.v).toFixed(1)}`;
			prev = p.km;
		}
		return d;
	}

	function nearest<T extends { km: number }>(pts: T[], km: number, within = 0.1): T | null {
		let best: T | null = null;
		for (const p of pts) if (!best || Math.abs(p.km - km) < Math.abs(best.km - km)) best = p;
		return best && Math.abs(best.km - km) <= within ? best : null;
	}
	function bandAt(bands: Band[], km: number): Band | null {
		return bands.find((b) => km >= b.km0 && km < b.km1) ?? null;
	}

	const bands = $derived(speedBand.filter((b) => b.km1 >= lo && b.km0 <= hi));
	const ownPath = $derived(linePath(visible(speed), 0, speedDom));
	const deltaPath = $derived(linePath(visible(delta), 1, deltaDom));
	// The window trails the newest fix: the dashed line takes over at the car with
	// the delta already known there, and goes on through the cells ahead.
	const aheadPath = $derived(linePath(visible([...delta, ...projected]), 1, deltaDom, Infinity));

	const ticks = $derived.by(() => {
		const step =
			TICK_STEPS_KM.find((st) => st * pxPerKm >= TICK_MIN_PX) ??
			TICK_STEPS_KM[TICK_STEPS_KM.length - 1];
		const out: number[] = [];
		const end = Math.min(hi, originKm + routeKm);
		for (let k = Math.ceil(Math.max(lo, originKm) / step) * step; k <= end + 1e-9; k += step)
			out.push(Math.round(k * 10) / 10);
		return out;
	});

	/** Every row's figures at `km`. */
	function figuresAt(km: number) {
		return {
			km,
			sb: bandAt(speedBand, km),
			sp: nearest(speed, km),
			de: nearest(delta, km, 0.15),
			gm: riverAt(km, 'mid'),
			gq1: riverAt(km, 'q1'),
			gq3: riverAt(km, 'q3'),
			td: nearest(todayOff, km, 0.15)
		};
	}
	/** The car's own place. */
	const readout = $derived(positionKm === null ? null : figuresAt(positionKm));
	const newest = $derived(trail.length ? trail[trail.length - 1] : null);
	/** The place under the pointer. */
	const tip = $derived.by(() => {
		if (hoverKm === null) return null;
		const ahead = positionKm !== null && hoverKm > positionKm;
		return { ...figuresAt(hoverKm), ahead, when: whenAt(trail, outlook, hoverKm) };
	});
	let tipW = $state(0);

	// ── Pointer: hover, wheel, pinch ────────────────────────────────────────────
	/** The pointer's x over the plot; the hover line stays with it while the road slides. */
	let pointer = $state<number | null>(null);
	/** The km a finger left the line at; null for a mouse. */
	let pinned = $state<number | null>(null);
	let svgEl: SVGSVGElement | undefined = $state();
	/** The km the window stands at. */
	let centre = 0;
	let lastRead = 0;
	/** The km under the pointer, into hoverKm; unforced at most every HOVER_MS. */
	function readHover(force: boolean) {
		if (pointer === null) {
			hoverKm = null;
			return;
		}
		const now = performance.now();
		if (!force && now - lastRead < HOVER_MS) return;
		lastRead = now;
		hoverKm = pinned ?? windowAt(centre)[0] + (pointer - ML) / pxPerKm;
	}
	// The map marker goes with the chart.
	$effect(() => () => {
		hoverKm = null;
	});

	/** The event's x over the plot; null beside it. */
	function plotX(e: PointerEvent): number | null {
		const r = (e.currentTarget as SVGElement).getBoundingClientRect();
		const px = e.clientX - r.left;
		const py = e.clientY - r.top;
		return px < ML || px > W - MR || py < 0 || py > H ? null : px;
	}
	function point(e: PointerEvent) {
		pinned = null;
		pointer = plotX(e);
		readHover(true);
	}
	function pin(px: number) {
		pinned = windowAt(centre)[0] + (px - ML) / pxPerKm;
		pointer = px;
		readHover(true);
	}
	function unpoint() {
		pinned = null;
		pointer = null;
		readHover(true);
	}
	/** Moves a finger's line with its place, and drops it with the place. */
	function follow() {
		if (pinned === null) return;
		const px = ML + (pinned - windowAt(centre)[0]) * pxPerKm;
		if (px < ML || px > W - MR) unpoint();
		else pointer = px;
	}

	// What a finger left standing goes when the reader goes on to something else.
	const held = $derived(pinned !== null);
	$effect(() => {
		const svg = svgEl;
		if (!held || !svg) return;
		const scrolled = (e: Event) => {
			if ((e.target as Node).contains(svg)) unpoint();
		};
		const pressed = (e: Event) => {
			if (!svg.contains(e.target as Node)) unpoint();
		};
		document.addEventListener('scroll', scrolled, { capture: true, passive: true });
		document.addEventListener('pointerdown', pressed, true);
		return () => {
			document.removeEventListener('scroll', scrolled, true);
			document.removeEventListener('pointerdown', pressed, true);
		};
	});

	function zoom(f: number) {
		if (positionKm !== null) spanKm = zoomedSpan(spanKm, f, routeKm);
	}
	// A horizontal or Shift wheel is a pan, which a followed window does not have.
	function onWheel(e: WheelEvent) {
		e.preventDefault();
		const d = wheelPixels(e, plotW);
		if (e.shiftKey || Math.abs(d.dx) > Math.abs(d.dy)) return;
		zoom(Math.exp(d.dy * WHEEL_ZOOM));
	}

	/** Touches on the chart, by pointer id: x. */
	const touches = new Map<number, number>();
	/** The two touches' distance at the last move. */
	let pinch: number | null = null;
	/** A lone finger's start, and whether it drags; null once a second one joined. */
	let press: { x: number; y: number; drag: boolean } | null = null;
	const apart = () => {
		const [p, q] = [...touches.values()];
		return Math.abs(p - q);
	};
	function onDown(e: PointerEvent) {
		if (e.pointerType !== 'touch') return;
		touches.set(e.pointerId, e.clientX);
		(e.currentTarget as SVGElement).setPointerCapture(e.pointerId);
		// Nothing shows yet: this may turn into a scroll of the column.
		if (touches.size === 1) press = { x: e.clientX, y: e.clientY, drag: false };
		else if (touches.size === 2) {
			pinch = apart();
			press = null;
			unpoint();
		}
	}
	function onMove(e: PointerEvent) {
		if (e.pointerType !== 'touch') {
			point(e);
			return;
		}
		if (!touches.has(e.pointerId)) return;
		touches.set(e.pointerId, e.clientX);
		if (pinch !== null) {
			const d = apart();
			if (pinch > 0 && d > 0) zoom(pinch / d);
			pinch = d;
			return;
		}
		if (!press) return;
		const dx = Math.abs(e.clientX - press.x);
		press.drag ||= dx > TAP_SLOP && dx > Math.abs(e.clientY - press.y);
		if (!press.drag) return;
		const px = plotX(e);
		if (px === null) unpoint();
		else pin(px);
	}
	function onUp(e: PointerEvent) {
		if (!touches.delete(e.pointerId)) return;
		if (touches.size < 2) pinch = null;
		const p = press;
		press = null;
		if (!p) return;
		const px = plotX(e);
		if (px === null) unpoint();
		else if (!p.drag && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= TAP_SLOP) {
			if (pointer !== null && Math.abs(px - pointer) <= SAME_PX) unpoint();
			else pin(px);
		}
	}

	/** A vertical swipe that starts to scroll the column takes the pointer: nothing was picked. */
	function onCancel(e: PointerEvent) {
		touches.delete(e.pointerId);
		if (touches.size < 2) pinch = null;
		press = null;
		unpoint();
	}

	// ── Per frame ───────────────────────────────────────────────────────────────
	// A frame moves the sliding layers and the speed dot; nothing else.
	const layers = new Set<SVGGElement>();
	function slides(el: SVGGElement) {
		layers.add(el);
		return { destroy: () => void layers.delete(el) };
	}
	let dotEl: SVGCircleElement | undefined = $state();
	function place(km: number, kmh: number, still: boolean) {
		centre = km;
		// Out of the drawn margin: redraw around here; the effect places it after.
		if (positionKm !== null && (refKm === null || Math.abs(km - refKm) > DRIFT * span)) {
			refKm = km;
			return;
		}
		const shift = `translate(${((ref - km) * pxPerKm).toFixed(2)},0)`;
		for (const el of layers) el.setAttribute('transform', shift);
		if (heatEl) heatEl.style.transform = `translateX(${((ref - km) * pxPerKm).toFixed(2)}px)`;
		dotEl?.setAttribute('cy', String(yIn(0, speedDom, kmh)));
		untrack(() => {
			follow();
			readHover(still);
		});
	}
	$effect(() => {
		// Read so that a new fix, a resize, a zoom or a redraw restarts the loop.
		void [positionKm, W, H, originKm, routeKm, span, refKm, speedDom, speed];
		const kmh = speed.length ? speed[speed.length - 1].v : 0;
		if (!playback || positionKm === null) {
			place(home, kmh, true);
			return;
		}
		let raf = 0;
		const frame = () => {
			const s = playback.sample(performance.now());
			if (s) {
				place(s.x, s.kmh, s.settled);
				if (s.settled) return;
			} else place(positionKm, kmh, true);
			raf = requestAnimationFrame(frame);
		};
		frame();
		return () => cancelAnimationFrame(raf);
	});
	const f0 = (v: number) => Math.round(v).toString();
	const f1 = (v: number) => (v >= 0 ? '+' : '') + v.toFixed(1);
	/** Seconds → "+m:ss". */
	const fms = (v: number) => {
		const a = Math.round(Math.abs(v));
		return `${v < 0 ? '−' : '+'}${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
	};
</script>

<div class="ldc" class:fill bind:clientWidth={W}>
	{#if readout}
		<div class="ldc-read">
			{#if newest}<b class="t">{clock(newest.t)}</b>{/if}
			<b>{readout.km.toFixed(2)} km</b>
			{#if readout.sp}<span><b>{f0(readout.sp.v)}</b> km/h</span>{/if}
			{#if readout.sb}<span class="k"
					>usual <b>{f0(readout.sb.mid)}</b> ({f0(readout.sb.lo)}–{f0(readout.sb.hi)})</span
				>{/if}
			{#if readout.de}<span>Δ <b>{f1(readout.de.v)}</b> s</span>{/if}
			{#if readout.td}<span>vs groove <b>{fms(readout.td.v)}</b></span>{/if}
			{#if readout.gm !== null && readout.gq1 !== null && readout.gq3 !== null}<span class="k"
					>its IQR {fms(readout.gq1 - readout.gm)}…{fms(readout.gq3 - readout.gm)}</span
				>{/if}
		</div>
	{/if}
	<!-- The svg lies out of flow, so its height never feeds the slot it is measured from. -->
	<div
		class="plot"
		style:height={fill ? null : `${H}px`}
		style:min-height={fill ? `${minH}px` : null}
		bind:clientHeight={slotH}
	>
		<!-- Under the svg, in the speed row's place: the other rows bring their own ground. -->
		<div
			class="heat"
			style:left="{ML}px"
			style:top="{top(0)}px"
			style:width="{Math.max(0, W - ML - MR)}px"
			style:height="{rowH[0]}px"
		>
			<canvas bind:this={heatEl}></canvas>
		</div>
		<svg
			bind:this={svgEl}
			width={W}
			height={H}
			role="img"
			aria-label="Speed, delta and clock against the groove along the travel"
			onpointerdown={onDown}
			onpointermove={onMove}
			onpointerup={onUp}
			onpointercancel={onCancel}
			onpointerleave={(e) => e.pointerType !== 'touch' && unpoint()}
			onwheel={onWheel}
		>
			<defs>
				<clipPath id="{uid}-plot"><rect x={ML} y={0} width={plotW} height={H} /></clipPath>
				<clipPath id="{uid}-driven"
					><rect x={ML} y={0} width={midX - ML} height={H - AXIS} /></clipPath
				>
				<clipPath id="{uid}-expected"
					><rect x={midX} y={0} width={ML + plotW - midX} height={H - AXIS} /></clipPath
				>
			</defs>

			<g clip-path="url(#{uid}-plot)">
				<g use:slides>
					{#if aheadFromKm !== null}
						<rect
							class="ahead"
							x={x(Math.max(aheadFromKm, lo))}
							y={0}
							width={Math.max(
								0,
								x(Math.min(originKm + routeKm, hi)) - x(Math.max(aheadFromKm, lo))
							)}
							height={H - AXIS}
						/>
					{/if}
				</g>
			</g>
			{#each rows as row, i (row.key)}
				<rect
					class="row-bg"
					class:clear={row.key === 'speed'}
					x={ML}
					y={top(i)}
					width={Math.max(0, W - ML - MR)}
					height={rowH[i]}
				/>
				<text class="lbl" x={4} y={top(i) + rowH[i] / 2 + 4}>{row.label}</text>
			{/each}
			<!-- Over the heat behind the device, as Route analysis: its line stands out there. -->
			{#if positionKm !== null}
				<rect class="driven-shade" x={ML} y={top(0)} width={midX - ML} height={rowH[0]} />
			{/if}
			<line class="zero" x1={ML} x2={W - MR} y1={yIn(1, deltaDom, 0)} y2={yIn(1, deltaDom, 0)} />

			<!-- Under the car and past it alike: the usual speed and the groove -->
			<g clip-path="url(#{uid}-plot)">
				<g class="slide" use:slides>
					<path class="mid" d={midPath(bands, 0, speedDom)} />
					{#each spectrum as c, k (k)}
						<rect class="cell" x={c.x} y={c.y} width={c.w} height={c.h} fill={c.fill} />
					{/each}
				</g>
			</g>
			{#if river.length}
				<line
					class="centre"
					x1={ML}
					x2={W - MR}
					y1={yIn(2, clockDom, 0)}
					y2={yIn(2, clockDom, 0)}
				/>
			{/if}

			<!-- Driven: ends at the car -->
			<g clip-path="url(#{uid}-driven)">
				<g use:slides>
					<path class="own" d={ownPath} />
					<path class="delta" d={deltaPath} />
					{#if river.length}
						<path class="today-case" d={todayPaths.in + todayPaths.late + todayPaths.early} />
						<path class="today" d={todayPaths.in} />
						<path class="today late" d={todayPaths.late} />
						<path class="today early" d={todayPaths.early} />
					{/if}
				</g>
			</g>
			<!-- Expected: starts at the car -->
			<g clip-path="url(#{uid}-expected)">
				<g use:slides>
					{#if aheadPath}
						<path class="proj" data-outlook={outlook ? '' : null} d={aheadPath} />
					{/if}
					{#if outlook && todayAhead}
						<path class="today-case" d={todayAhead} />
						<path class="today onward" d={todayAhead} />
					{/if}
				</g>
			</g>

			<text class="tick-y" x={ML - 3} y={top(0) + 9}>{f0(speedDom[1])}</text>
			<text class="tick-y" x={ML - 3} y={top(0) + rowH[0]}>{f0(speedDom[0])}</text>
			<text class="tick-y" x={ML - 3} y={top(1) + 9}>{f0(deltaDom[1])}</text>
			<text class="tick-y" x={ML - 3} y={top(1) + rowH[1]}>{f0(deltaDom[0])}</text>
			{#if river.length}
				<text class="river-lbl" x={ML} y={top(2) - 3}
					>{riverLabel}{W >= 640
						? ' · centre: its median · brighter: more past runs · line: today, red later / green earlier than its IQR'
						: ''}</text
				>
				<text class="river-dir" x={W - MR - 4} y={top(2) + 11}>late ↑</text>
				<text class="river-dir" x={W - MR - 4} y={top(2) + rowH[2] - 4}>early ↓</text>
				<text class="tick-y" x={ML - 3} y={top(2) + 9}>{fms(clockDom[1])}</text>
				<text class="tick-y" x={ML - 3} y={top(2) + rowH[2]}>{fms(clockDom[0])}</text>
			{:else if riverNote}
				<text class="river-note" x={ML} y={top(2) + NOTE_H - 3}>{riverNote}</text>
			{/if}

			{#if positionKm !== null}
				<line class="now" x1={midX} x2={midX} y1={0} y2={H - AXIS} />
				<circle bind:this={dotEl} class="dot" cx={midX} r="3.5" />
			{/if}
			{#if pointer !== null}
				<line class="hover" x1={pointer} x2={pointer} y1={0} y2={H - AXIS} />
			{/if}
			<g clip-path="url(#{uid}-plot)">
				<g use:slides>
					{#each ticks as t (t)}
						<text class="tick-x" x={x(t)} y={H - 4}>{t}</text>
					{/each}
				</g>
			</g>
			<text class="tick-x unit" x={ML - 3} y={H - 4}>km</text>
		</svg>
	</div>
	{#if tip && pointer !== null}
		<div
			class="tip"
			style:left="{tipLeft(pointer, tipW, W)}px"
			style:bottom="{H + 2}px"
			bind:offsetWidth={tipW}
		>
			{#if tip.when}
				<div class="when">
					<b>{clock(tip.when.t)}</b>
					{#if tip.when.ahead}
						· in {mmss(tip.when.inS)} <span class="k">· usual {clock(tip.when.usualT)}</span>
					{:else}
						· {mmss(tip.when.agoS)} ago
					{/if}
				</div>
			{/if}
			<div class="figs">
				<span>{tip.km.toFixed(2)} km</span>
				{#if tip.ahead}
					{#if tip.sb}<span
							>usual <b>{f0(tip.sb.mid)}</b> ({f0(tip.sb.lo)}–{f0(tip.sb.hi)}) km/h</span
						>{/if}
					{#if tip.when?.ahead}<span>Δ <b>{f1(tip.when.deltaS)}</b> s</span>{/if}
				{:else}
					{#if tip.sp}<span><b>{f0(tip.sp.v)}</b> km/h</span>{/if}
					{#if tip.de}<span>Δ <b>{f1(tip.de.v)}</b> s</span>{/if}
					{#if tip.td}<span>vs groove <b>{fms(tip.td.v)}</b></span>{/if}
				{/if}
				{#if tip.gm !== null && tip.gq1 !== null && tip.gq3 !== null}<span class="k"
						>its IQR {fms(tip.gq1 - tip.gm)}…{fms(tip.gq3 - tip.gm)}</span
					>{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.ldc {
		width: 100%;
		position: relative;
	}
	/* Grows into what the column has left and never under its own minimum. */
	.ldc.fill {
		flex: 1 0 auto;
		display: flex;
		flex-direction: column;
	}
	.plot {
		position: relative;
		overflow: hidden;
	}
	.ldc.fill .plot {
		flex: 1 1 0;
	}
	.ldc-read {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 12px;
		font-size: 11.5px;
		color: var(--km-text-2);
		min-height: 16px;
		margin-bottom: 2px;
	}
	/* A figure goes to the next line whole. */
	.ldc-read > * {
		white-space: nowrap;
	}
	.ldc-read .k {
		color: var(--km-text-muted);
	}
	.heat {
		position: absolute;
		overflow: hidden;
		background: var(--km-surface-sunk);
	}
	.heat canvas {
		position: absolute;
		top: 0;
		will-change: transform;
	}
	svg {
		display: block;
		position: absolute;
		top: 0;
		left: 0;
		/* A vertical swipe scrolls the column; taps, sideways drags and the pinch stay here. */
		touch-action: pan-y;
		user-select: none;
	}
	.tip {
		position: absolute;
		pointer-events: none;
		width: max-content;
		max-width: 100%;
		box-sizing: border-box;
		background: var(--km-glass-tip);
		border: 1px solid var(--km-line-soft);
		border-radius: 4px;
		padding: 4px 8px;
		font-size: 11.5px;
		line-height: 1.3;
		color: var(--km-text-2);
	}
	.tip .k {
		color: var(--km-text-faint);
	}
	.figs {
		display: flex;
		flex-wrap: wrap;
		gap: 0 10px;
	}
	/* A figure goes to the next line whole, never its unit alone. */
	.figs span {
		white-space: nowrap;
	}
	.row-bg {
		fill: var(--km-surface-sunk);
	}
	/* The heat below the svg is the speed row's ground. */
	.row-bg.clear {
		fill: none;
	}
	.ahead {
		fill: var(--km-tint-05);
	}
	.lbl {
		fill: var(--km-text-muted);
		font-size: 10px;
	}
	.tick-y {
		fill: var(--km-text-faint-2);
		font-size: 9.5px;
		text-anchor: end;
	}
	.tick-x {
		fill: var(--km-text-muted);
		font-size: 10px;
		text-anchor: middle;
	}
	.tick-x.unit {
		text-anchor: end;
	}
	.driven-shade {
		fill: var(--km-chart-shade);
	}
	/* Both lines as Route analysis draws them on the heat. */
	.mid {
		fill: none;
		stroke: var(--km-chart-spine);
		stroke-width: 1.3;
		stroke-dasharray: 4 3;
	}
	.own {
		fill: none;
		stroke: var(--km-text-strong);
		stroke-width: 2;
	}
	.zero {
		stroke: var(--km-text-faint-4);
		stroke-width: 1;
	}
	.delta {
		fill: none;
		stroke: var(--km-amber);
		stroke-width: 1.8;
	}
	.cell {
		shape-rendering: crispEdges;
	}
	.centre {
		stroke: var(--km-glass-text-50);
		stroke-width: 1;
		stroke-dasharray: 2 3;
	}
	.today-case {
		fill: none;
		stroke: var(--km-chart-halo);
		stroke-width: 3.6;
		stroke-linecap: round;
	}
	.today {
		fill: none;
		stroke: var(--km-text-strong);
		stroke-width: 1.8;
		stroke-linecap: round;
	}
	.today.onward {
		stroke-dasharray: 4 3;
		stroke-linecap: butt;
	}
	.today.late {
		stroke: var(--km-danger);
	}
	.today.early {
		stroke: var(--km-ok-up);
	}
	.river-lbl {
		fill: var(--km-text-cool);
		font-size: 10px;
	}
	.river-dir {
		fill: var(--km-text-faint-2);
		font-size: 9.5px;
		text-anchor: end;
		/* Ahead, the spectrum runs under them. */
		stroke: var(--km-surface-sunk);
		stroke-width: 3;
		paint-order: stroke;
	}
	.river-note {
		fill: var(--km-text-faint);
		font-size: 11px;
	}
	.proj {
		fill: none;
		stroke: var(--km-amber);
		stroke-width: 1.4;
		stroke-dasharray: 4 3;
	}
	.now {
		stroke: var(--km-text-strong);
		stroke-width: 1;
		stroke-dasharray: 3 3;
	}
	.dot {
		fill: var(--km-text-strong);
		stroke: var(--km-chart-halo);
		stroke-width: 1.2;
	}
	.hover {
		stroke: var(--km-glass-text-60);
		stroke-width: 1;
	}
</style>
