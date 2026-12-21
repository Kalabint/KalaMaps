<!--
  The live drive along distance, three rows on one km axis: speed against the
  usual moving speed band (p10–p90, median line), the running delta with its
  projection over the stretch ahead, and the clock against the device's groove as a spectrum: per anchor,
  the density of its past traversals' clocks around the groove's median (the
  centre line), today's offset from it as a line over it; later is up. The stretch ahead (the prediction) is shaded; the device is
  the vertical line. Hovering reads all rows at that km.
-->
<script module lang="ts">
	/** A span of the corridor and the usual band over it: p10, median, p90. */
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
	import { kde } from '$lib/utils/liveGroove';
	import type { Playback } from '$lib/utils/flybyPlayback';

	let {
		speedBand,
		speed,
		delta,
		projection,
		positionKm,
		aheadFromKm,
		routeKm,
		originKm = 0,
		playback = null,
		river = [],
		riverToday = [],
		riverLabel = '',
		riverNote = null
	}: {
		speedBand: Band[];
		/** The device's own speed at each fix, km along the corridor. */
		speed: { km: number; v: number }[];
		/** Running delta, s, at the end of each piece on this corridor. */
		delta: { km: number; v: number }[];
		/** Delta now and at the end of the stretch ahead. */
		projection: { km0: number; v0: number; km1: number; v1: number } | null;
		/** The newest fix's x on the distance axis: the readout's km; the line itself follows `playback`. */
		positionKm: number | null;
		aheadFromKm: number | null;
		/** Length of the km axis, from `originKm`. */
		routeKm: number;
		/** Axis km at the left edge of the plot. */
		originKm?: number;
		/**
		 * The live cursor's sampler: the now line and the speed dot follow it every
		 * animation frame, by moving those two elements only. Null: the line stands
		 * at positionKm.
		 */
		playback?: Playback | null;
		/** The groove along the drive; empty without one. */
		river?: RiverPoint[];
		/** Today's clock, s after the groove's centre minute. */
		riverToday?: { km: number; v: number }[];
		riverLabel?: string;
		/** Shown in the clock row instead of a river: why there is none. */
		riverNote?: string | null;
	} = $props();

	const ML = 40;
	const MR = 8;
	const ROWS = [
		{ key: 'speed', label: 'km/h', h: 72 },
		{ key: 'delta', label: 'Δ s', h: 46 },
		{ key: 'clock', label: 'clock', h: 96 }
	] as const;
	const GAP = 4;
	const AXIS = 18;
	/** Room above the clock row for its legend, so the legend never covers the trace. */
	const CLOCK_HEAD = 13;
	const H = ROWS.reduce((s, r) => s + r.h + GAP, 0) + AXIS + CLOCK_HEAD;

	let W = $state(600);
	let hoverKm = $state<number | null>(null);

	const x = (km: number) => ML + ((km - originKm) / Math.max(routeKm, 1e-6)) * (W - ML - MR);
	const top = (i: number) =>
		ROWS.slice(0, i).reduce((s, r) => s + r.h + GAP, 0) + (i >= 2 ? CLOCK_HEAD : 0);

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

	const speedDom = $derived(
		extent([...speedBand.map((b) => b.hi), ...speed.map((p) => p.v)], 0.05, [0, 30])
	);
	const deltaDom = $derived(
		extent(
			[...delta.map((p) => p.v), ...(projection ? [projection.v0, projection.v1] : [])],
			0.1,
			[-5, 5]
		)
	);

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
		return span;
	});
	const clockDom = $derived([-clockSpan, clockSpan] as [number, number]);

	/** Vertical cells per anchor column of the spectrum. */
	const SPECTRUM_BINS = 48;
	/**
	 * The spectrum: one column per anchor, half way to each neighbour (at most
	 * 100 m), cells coloured by the members' clock density there around the
	 * median, scaled to the densest cell in view.
	 */
	const spectrum = $derived.by(() => {
		const h = ROWS[2].h / SPECTRUM_BINS;
		const ys = Array.from(
			{ length: SPECTRUM_BINS },
			(_, b) => clockSpan - ((b + 0.5) * 2 * clockSpan) / SPECTRUM_BINS
		);
		const cols = river.map((r, k) => {
			const prev = river[k - 1]?.km;
			const next = river[k + 1]?.km;
			const half = (o: number | undefined) =>
				o === undefined ? 0.1 : Math.abs(r.km - o) > 0.5 ? 0.1 : Math.abs(r.km - o) / 2;
			return {
				x0: x(r.km - half(prev ?? next)),
				x1: x(r.km + half(next ?? prev)),
				dens: kde(
					r.vals.map((v) => v - r.mid),
					ys
				)
			};
		});
		let max = 0;
		for (const c of cols) for (const d of c.dens) max = Math.max(max, d);
		const out: { x: number; y: number; w: number; h: number; fill: string }[] = [];
		for (const c of cols)
			c.dens.forEach((d, b) => {
				const t = max > 0 ? d / max : 0;
				if (t >= 0.04)
					out.push({
						x: c.x0,
						y: top(2) + b * h,
						w: Math.max(1, c.x1 - c.x0),
						h,
						fill: spectrumColor(t)
					});
			});
		return out;
	});

	/** Density 0..1 → colour: dark blue, cyan, yellow, near white, as an SDR waterfall. */
	function spectrumColor(t: number): string {
		const stops: [number, number, number, number, number][] = [
			[0, 15, 23, 42, 0],
			[0.3, 30, 58, 138, 0.7],
			[0.45, 8, 145, 178, 1],
			[0.75, 250, 204, 21, 1],
			[1, 254, 249, 195, 1]
		];
		let k = 1;
		while (k < stops.length - 1 && stops[k][0] < t) k++;
		const [t0, r0, g0, b0, a0] = stops[k - 1];
		const [t1, r1, g1, b1, a1] = stops[k];
		const f = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
		const m = (u: number, v: number) => u + (v - u) * f;
		return `rgba(${Math.round(m(r0, r1))},${Math.round(m(g0, g1))},${Math.round(m(b0, b1))},${m(a0, a1).toFixed(2)})`;
	}

	/**
	 * Today's offset in three paths by where each step ends: above the IQR (late),
	 * below it (early), inside it.
	 */
	const todayPaths = $derived.by(() => {
		const out = { in: '', late: '', early: '' };
		for (let k = 1; k < todayOff.length; k++) {
			const a = todayOff[k - 1];
			const b = todayOff[k];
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

	function yIn(i: number, dom: [number, number], v: number): number {
		const h = ROWS[i].h;
		const c = Math.max(dom[0], Math.min(dom[1], v));
		return top(i) + h - ((c - dom[0]) / (dom[1] - dom[0])) * h;
	}

	/** One closed polygon per contiguous run of bands (a gap > 50 m breaks it). */
	function bandPath(bands: Band[], i: number, dom: [number, number]): string {
		let d = '';
		let run: Band[] = [];
		const flush = () => {
			if (!run.length) return;
			const upper = run.map(
				(b) =>
					`${x(b.km0).toFixed(1)},${yIn(i, dom, b.hi).toFixed(1)}L${x(b.km1).toFixed(1)},${yIn(i, dom, b.hi).toFixed(1)}`
			);
			const lower = [...run]
				.reverse()
				.map(
					(b) =>
						`${x(b.km1).toFixed(1)},${yIn(i, dom, b.lo).toFixed(1)}L${x(b.km0).toFixed(1)},${yIn(i, dom, b.lo).toFixed(1)}`
				);
			d += `M${upper.join('L')}L${lower.join('L')}Z`;
			run = [];
		};
		for (const b of bands) {
			if (run.length && b.km0 - run[run.length - 1].km1 > 0.05) flush();
			run.push(b);
		}
		flush();
		return d;
	}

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

	const ticks = $derived.by(() => {
		const step = routeKm > 12 ? 2 : routeKm > 5 ? 1 : routeKm > 2 ? 0.5 : 0.2;
		const out: number[] = [];
		for (let k = Math.ceil(originKm / step) * step; k <= originKm + routeKm + 1e-9; k += step)
			out.push(Math.round(k * 10) / 10);
		return out;
	});

	const at = $derived(hoverKm ?? positionKm);
	const readout = $derived.by(() => {
		if (at === null) return null;
		const sb = bandAt(speedBand, at);
		const sp = nearest(speed, at);
		const de = nearest(delta, at, 0.15);
		const gm = riverAt(at, 'mid');
		const gq1 = riverAt(at, 'q1');
		const gq3 = riverAt(at, 'q3');
		const td = nearest(todayOff, at, 0.15);
		return { km: at, sb, sp, de, gm, gq1, gq3, td };
	});

	function onMove(e: PointerEvent) {
		const r = (e.currentTarget as SVGElement).getBoundingClientRect();
		const px = e.clientX - r.left;
		hoverKm = px < ML || px > W - MR ? null : originKm + ((px - ML) / (W - ML - MR)) * routeKm;
	}
	// The now line, the speed dot and the clip that ends the own line at them move per
	// frame; nothing else on the chart does. Re-run when what places them changes.
	let nowEl: SVGLineElement | undefined = $state();
	let dotEl: SVGCircleElement | undefined = $state();
	let clipEl: SVGRectElement | undefined = $state();
	function place(km: number, kmh: number) {
		const px = Math.max(ML, Math.min(W - MR, x(km)));
		nowEl?.setAttribute('x1', String(px));
		nowEl?.setAttribute('x2', String(px));
		dotEl?.setAttribute('cx', String(px));
		dotEl?.setAttribute('cy', String(yIn(0, speedDom, kmh)));
		clipEl?.setAttribute('width', String(Math.max(0, px - ML)));
	}
	$effect(() => {
		if (!playback || positionKm === null) return;
		// Read so that a new fix, a resize or a new corridor restarts the loop.
		void [positionKm, W, originKm, routeKm, speedDom];
		let raf = 0;
		const frame = () => {
			const s = playback.sample(performance.now());
			if (s) {
				place(s.x, s.kmh);
				if (s.settled) return;
			}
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

<div class="ldc" bind:clientWidth={W}>
	{#if readout}
		<div class="ldc-read">
			<b>{readout.km.toFixed(2)} km</b>
			{#if readout.sp}<span>you <b>{f0(readout.sp.v)}</b> km/h</span>{/if}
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
	<svg
		width={W}
		height={H}
		role="img"
		aria-label="Speed, delta and clock against the groove along the travel"
		onpointermove={onMove}
		onpointerleave={() => (hoverKm = null)}
	>
		{#if aheadFromKm !== null}
			<rect
				class="ahead"
				x={x(aheadFromKm)}
				y={0}
				width={Math.max(0, x(routeKm) - x(aheadFromKm))}
				height={H - AXIS}
			/>
		{/if}
		{#each ROWS as row, i (row.key)}
			<rect class="row-bg" x={ML} y={top(i)} width={Math.max(0, W - ML - MR)} height={row.h} />
			<text class="lbl" x={4} y={top(i) + row.h / 2 + 4}>{row.label}</text>
		{/each}

		<!-- Speed -->
		<path class="band" d={bandPath(speedBand, 0, speedDom)} />
		<path class="mid" d={midPath(speedBand, 0, speedDom)} />
		<clipPath id="ldc-own-clip"
			><rect
				bind:this={clipEl}
				x={ML}
				y={top(0)}
				width={playback ? 0 : Math.max(0, W - ML - MR)}
				height={ROWS[0].h}
			/></clipPath
		>
		<path
			class="own"
			d={linePath(speed, 0, speedDom)}
			clip-path={playback ? 'url(#ldc-own-clip)' : null}
		/>
		<text class="tick-y" x={ML - 3} y={top(0) + 9}>{f0(speedDom[1])}</text>
		<text class="tick-y" x={ML - 3} y={top(0) + ROWS[0].h}>{f0(Math.max(0, speedDom[0]))}</text>

		<!-- Delta -->
		<line class="zero" x1={ML} x2={W - MR} y1={yIn(1, deltaDom, 0)} y2={yIn(1, deltaDom, 0)} />
		<path class="delta" d={linePath(delta, 1, deltaDom)} />
		{#if projection}
			<line
				class="proj"
				x1={x(projection.km0)}
				y1={yIn(1, deltaDom, projection.v0)}
				x2={x(projection.km1)}
				y2={yIn(1, deltaDom, projection.v1)}
			/>
		{/if}
		<text class="tick-y" x={ML - 3} y={top(1) + 9}>{f0(deltaDom[1])}</text>
		<text class="tick-y" x={ML - 3} y={top(1) + ROWS[1].h}>{f0(deltaDom[0])}</text>

		<!-- Clock against the groove: later is up -->
		{#if river.length}
			{#each spectrum as c, k (k)}
				<rect class="cell" x={c.x} y={c.y} width={c.w} height={c.h} fill={c.fill} />
			{/each}
			<line class="centre" x1={ML} x2={W - MR} y1={yIn(2, clockDom, 0)} y2={yIn(2, clockDom, 0)} />
			<path class="today-case" d={todayPaths.in + todayPaths.late + todayPaths.early} />
			<path class="today" d={todayPaths.in} />
			<path class="today late" d={todayPaths.late} />
			<path class="today early" d={todayPaths.early} />
			<text class="river-lbl" x={ML} y={top(2) - 3}
				>{riverLabel}{W >= 640
					? ' · centre: its median · brighter: more past runs · line: today, red later / green earlier than its IQR'
					: ''}</text
			>
			<text class="river-dir" x={W - MR - 4} y={top(2) + 11}>late ↑</text>
			<text class="river-dir" x={W - MR - 4} y={top(2) + ROWS[2].h - 4}>early ↓</text>
			<text class="tick-y" x={ML - 3} y={top(2) + 9}>{fms(clockDom[1])}</text>
			<text class="tick-y" x={ML - 3} y={top(2) + ROWS[2].h}>{fms(clockDom[0])}</text>
		{:else if riverNote}
			<text class="river-note" x={ML + 8} y={top(2) + ROWS[2].h / 2 + 4}>{riverNote}</text>
		{/if}

		{#if positionKm !== null}
			<line
				bind:this={nowEl}
				class="now"
				x1={x(positionKm)}
				x2={x(positionKm)}
				y1={0}
				y2={H - AXIS}
			/>
			<circle
				bind:this={dotEl}
				class="dot"
				cx={x(positionKm)}
				cy={yIn(0, speedDom, speed.length ? speed[speed.length - 1].v : 0)}
				r="3.5"
			/>
		{/if}
		{#if hoverKm !== null}
			<line class="hover" x1={x(hoverKm)} x2={x(hoverKm)} y1={0} y2={H - AXIS} />
		{/if}
		{#each ticks as t (t)}
			<text class="tick-x" x={x(t)} y={H - 4}>{t}</text>
		{/each}
		<text class="tick-x unit" x={W - MR} y={H - 4}>km</text>
	</svg>
</div>

<style>
	.ldc {
		width: 100%;
		position: relative;
	}
	.ldc-read {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 12px;
		font-size: 11.5px;
		color: #ddd;
		min-height: 16px;
		margin-bottom: 2px;
	}
	.ldc-read .k {
		color: #999;
	}
	svg {
		display: block;
		touch-action: none;
	}
	.row-bg {
		fill: #1e1e1e;
	}
	.ahead {
		fill: rgba(255, 255, 255, 0.05);
	}
	.lbl {
		fill: #9e9e9e;
		font-size: 10px;
	}
	.tick-y {
		fill: #777;
		font-size: 9.5px;
		text-anchor: end;
	}
	.tick-x {
		fill: #9e9e9e;
		font-size: 10px;
		text-anchor: middle;
	}
	.tick-x.unit {
		text-anchor: end;
	}
	.band {
		fill: rgba(96, 165, 250, 0.3);
	}
	.mid {
		fill: none;
		stroke: #60a5fa;
		stroke-width: 1;
	}
	.own {
		fill: none;
		stroke: #fff;
		stroke-width: 1.6;
	}
	.zero {
		stroke: #555;
		stroke-width: 1;
	}
	.delta {
		fill: none;
		stroke: #fbbf24;
		stroke-width: 1.8;
	}
	.cell {
		shape-rendering: crispEdges;
	}
	.centre {
		stroke: rgba(255, 255, 255, 0.45);
		stroke-width: 1;
		stroke-dasharray: 2 3;
	}
	.today-case {
		fill: none;
		stroke: rgba(0, 0, 0, 0.75);
		stroke-width: 3.6;
		stroke-linecap: round;
	}
	.today {
		fill: none;
		stroke: #fff;
		stroke-width: 1.8;
		stroke-linecap: round;
	}
	.today.late {
		stroke: #f87171;
	}
	.today.early {
		stroke: #4ade80;
	}
	.river-lbl {
		fill: #cbd5e1;
		font-size: 10px;
	}
	.river-dir {
		fill: #777;
		font-size: 9.5px;
		text-anchor: end;
	}
	.river-note {
		fill: #888;
		font-size: 11px;
	}
	.proj {
		stroke: #fbbf24;
		stroke-width: 1.4;
		stroke-dasharray: 4 3;
	}
	.now {
		stroke: #fff;
		stroke-width: 1;
		stroke-dasharray: 3 3;
	}
	.dot {
		fill: #fff;
		stroke: rgba(0, 0, 0, 0.8);
		stroke-width: 1.2;
	}
	.hover {
		stroke: rgba(255, 255, 255, 0.6);
		stroke-width: 1;
	}
</style>
