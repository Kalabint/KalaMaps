<!--
  The live drive along distance, three rows on one km axis: speed against the
  usual moving speed band (p10–p90, median line), acceleration against the
  usual band here, and the running delta with its projection over the stretch
  ahead. The stretch ahead (the prediction) is shaded; the device is the
  vertical line. Hovering reads all three rows at that km.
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
</script>

<script lang="ts">
	let {
		speedBand,
		accelBand,
		speed,
		accel,
		delta,
		projection,
		positionKm,
		aheadFromKm,
		routeKm
	}: {
		speedBand: Band[];
		accelBand: Band[];
		/** The device's own speed at each fix, km along the corridor. */
		speed: { km: number; v: number }[];
		accel: { km: number; v: number }[];
		/** Running delta, s, at the end of each piece on this corridor. */
		delta: { km: number; v: number }[];
		/** Delta now and at the end of the stretch ahead. */
		projection: { km0: number; v0: number; km1: number; v1: number } | null;
		positionKm: number | null;
		aheadFromKm: number | null;
		routeKm: number;
	} = $props();

	const ML = 40;
	const MR = 8;
	const ROWS = [
		{ key: 'speed', label: 'km/h', h: 72 },
		{ key: 'accel', label: 'm/s²', h: 46 },
		{ key: 'delta', label: 'Δ s', h: 46 }
	] as const;
	const GAP = 4;
	const AXIS = 18;
	const H = ROWS.reduce((s, r) => s + r.h + GAP, 0) + AXIS;

	let W = $state(600);
	let hoverKm = $state<number | null>(null);

	const x = (km: number) => ML + (km / Math.max(routeKm, 1e-6)) * (W - ML - MR);
	const top = (i: number) => ROWS.slice(0, i).reduce((s, r) => s + r.h + GAP, 0);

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
	const accelDom = $derived.by(() => {
		const m = Math.min(
			4,
			Math.max(
				1,
				...accelBand.flatMap((b) => [Math.abs(b.lo), Math.abs(b.hi)]),
				...accel.map((p) => Math.abs(p.v))
			)
		);
		return [-m * 1.1, m * 1.1] as [number, number];
	});
	const deltaDom = $derived(
		extent(
			[...delta.map((p) => p.v), ...(projection ? [projection.v0, projection.v1] : [])],
			0.1,
			[-5, 5]
		)
	);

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
		for (let k = 0; k <= routeKm + 1e-9; k += step) out.push(Math.round(k * 10) / 10);
		return out;
	});

	const at = $derived(hoverKm ?? positionKm);
	const readout = $derived.by(() => {
		if (at === null) return null;
		const sb = bandAt(speedBand, at);
		const ab = bandAt(accelBand, at);
		const sp = nearest(speed, at);
		const ac = nearest(accel, at);
		const de = nearest(delta, at, 0.15);
		return { km: at, sb, ab, sp, ac, de };
	});

	function onMove(e: PointerEvent) {
		const r = (e.currentTarget as SVGElement).getBoundingClientRect();
		const px = e.clientX - r.left;
		hoverKm = px < ML || px > W - MR ? null : ((px - ML) / (W - ML - MR)) * routeKm;
	}
	const f0 = (v: number) => Math.round(v).toString();
	const f1 = (v: number) => (v >= 0 ? '+' : '') + v.toFixed(1);
</script>

<div class="ldc" bind:clientWidth={W}>
	{#if readout}
		<div class="ldc-read">
			<b>{readout.km.toFixed(2)} km</b>
			{#if readout.sp}<span>you <b>{f0(readout.sp.v)}</b> km/h</span>{/if}
			{#if readout.sb}<span class="k"
					>usual <b>{f0(readout.sb.mid)}</b> ({f0(readout.sb.lo)}–{f0(readout.sb.hi)})</span
				>{/if}
			{#if readout.ac}<span>acc <b>{f1(readout.ac.v)}</b> m/s²</span>{/if}
			{#if readout.ab}<span class="k">usual {f1(readout.ab.lo)}…{f1(readout.ab.hi)}</span>{/if}
			{#if readout.de}<span>Δ <b>{f1(readout.de.v)}</b> s</span>{/if}
		</div>
	{/if}
	<svg
		width={W}
		height={H}
		role="img"
		aria-label="Speed, acceleration and delta along the travel"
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
		<path class="own" d={linePath(speed, 0, speedDom)} />
		<text class="tick-y" x={ML - 3} y={top(0) + 9}>{f0(speedDom[1])}</text>
		<text class="tick-y" x={ML - 3} y={top(0) + ROWS[0].h}>{f0(Math.max(0, speedDom[0]))}</text>

		<!-- Acceleration -->
		<line class="zero" x1={ML} x2={W - MR} y1={yIn(1, accelDom, 0)} y2={yIn(1, accelDom, 0)} />
		<path class="band" d={bandPath(accelBand, 1, accelDom)} />
		<path class="mid" d={midPath(accelBand, 1, accelDom)} />
		<path class="own" d={linePath(accel, 1, accelDom, 0.1)} />
		<text class="tick-y" x={ML - 3} y={top(1) + 9}>{f1(accelDom[1] / 1.1)}</text>
		<text class="tick-y" x={ML - 3} y={top(1) + ROWS[1].h}>{f1(accelDom[0] / 1.1)}</text>

		<!-- Delta -->
		<line class="zero" x1={ML} x2={W - MR} y1={yIn(2, deltaDom, 0)} y2={yIn(2, deltaDom, 0)} />
		<path class="delta" d={linePath(delta, 2, deltaDom)} />
		{#if projection}
			<line
				class="proj"
				x1={x(projection.km0)}
				y1={yIn(2, deltaDom, projection.v0)}
				x2={x(projection.km1)}
				y2={yIn(2, deltaDom, projection.v1)}
			/>
		{/if}
		<text class="tick-y" x={ML - 3} y={top(2) + 9}>{f0(deltaDom[1])}</text>
		<text class="tick-y" x={ML - 3} y={top(2) + ROWS[2].h}>{f0(deltaDom[0])}</text>

		{#if positionKm !== null}
			<line class="now" x1={x(positionKm)} x2={x(positionKm)} y1={0} y2={H - AXIS} />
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
	.hover {
		stroke: rgba(255, 255, 255, 0.6);
		stroke-width: 1;
	}
</style>
