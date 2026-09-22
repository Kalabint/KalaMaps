<script lang="ts">
	/**
	 * The route-analysis corridor as a window that moves with the device.
	 *
	 * Draws a slice of the baked strip per frame (one drawImage of a source rect),
	 * with the corridor's p50 as a spine, the device's own recent speed over it, and
	 * a band naming the section being travelled. The window eases toward its target
	 * rather than snapping, so a section boundary reads as a camera move.
	 *
	 * Nothing is drawn ahead of the marker from the device's own run: live, that
	 * data does not exist yet. Ahead is history (p50) and, when the caller supplies
	 * one, the predicted path's corridor, which starts at `predictionFromKm`.
	 */
	import { onMount, onDestroy } from 'svelte';
	import { sectionAtKm, windowFor, type Corridor, type Section } from '$lib/components/stats/flyby';

	export let corridor: Corridor | null = null;
	export let strip: HTMLCanvasElement | null = null;
	export let sections: Section[] = [];
	/** Live position as distance along the corridor, km. */
	export let positionKm = 0;
	/**
	 * The DEVICE's own timestamp for `positionKm`, epoch ms, from the fix.
	 *
	 * Not the arrival time. Arrival carries the relay, the socket and the store
	 * update on top of the device's own interval, and interpolating on it makes
	 * every network hiccup a position error.
	 */
	export let positionT = 0;
	/**
	 * How far the corridor's zero moved at the last rebuild, km.
	 *
	 * The caller measures one fix against both the old corridor and the new one,
	 * so this is the coordinate change with the device's real travel already taken
	 * out. Deriving it here instead, as the difference between the new position
	 * and the last one buffered, folded in the 250 m of travel that triggered the
	 * rebuild and the round trip that served it, and erasing that made the jump
	 * worse rather than better: 3.25 px became 5.94 px on the same replay.
	 */
	export let rebaseKm = 0;
	export let speedKmh = 0;
	/** The device's own recent fixes: distance along the corridor and speed. */
	export let trail: { km: number; kmh: number }[] = [];
	/** Where the corridor stops being history and becomes prediction, km; null = all history. */
	export let predictionFromKm: number | null = null;
	export let mode: 'follow' | 'section' | 'whole' = 'section';
	export let followSpanKm = 4;
	export let height = 260;
	/** Take the height of the slot instead of `height`: on a phone the fixed
	    box leaves most of the screen empty. */
	export let fill = false;

	const ML = 46;
	const MR = 14;
	const MT = 40;
	const MB = 26;
	const BAND_H = 22;
	/** Where `now` sits across the plot. 0.5 = the middle. */
	const ANCHOR = 0.5;
	/** Bounds on the sampling lag, ms. Below the first the buffer runs dry between
	    fixes; above the second the marker is too far behind to be useful. */
	const LAG_MIN_MS = 400;
	const LAG_MAX_MS = 3000;
	/**
	 * Longest interval still treated as one continuous move, ms.
	 *
	 * 1 Hz is the median, not the distribution: over moving fixes on
	 * a phone and a car, p99 is 1-2 s but p999 is 34-133 s and the worst is 592 s,
	 * with 0.5-0.7% of intervals over 5 s. Spreading a gap like that evenly would
	 * crawl the marker at a fraction of real speed for its whole length, so past
	 * this the gap is a cut, not a move, and the marker is placed rather than
	 * animated.
	 */
	const GAP_MAX_MS = 5000;

	let wrap: HTMLDivElement | null = null;
	let canvas: HTMLCanvasElement | null = null;
	let ctx: CanvasRenderingContext2D | null = null;
	let raf = 0;
	let last = 0;
	let km0 = 0;
	let km1 = 1;
	let settled = false;
	let hoverKm: number | null = null;
	/** Where the marker is drawn: the fix buffer sampled at `now - lag`. */
	let shownKm = 0;
	let lastCorridor: Corridor | null = null;
	/** The two most recent positions on the DEVICE's clock, oldest first. */
	let prev: { t: number; km: number } | null = null;
	let cur: { t: number; km: number } | null = null;
	/**
	 * The one place the device clock and the frame clock are tied together: the
	 * rAF timestamp of the first frame drawn after `cur` arrived. Device time is
	 * then `cur.t + (ts - curFrameTs)`, advanced by rAF's own stamp and nothing
	 * else, so scheduling jitter cannot move the marker. -1 until the next frame
	 * claims it.
	 */
	let curFrameTs = -1;
	/** Observed spacing of the last few fixes, ms; the lag follows it. */
	let gaps: number[] = [];
	let lagMs = 1000;

	$: routeKm = corridor?.routeKm ?? 0;
	$: topKmh = corridor?.topKmh ?? 1;
	$: colM = corridor?.colM ?? 20;

	const colOf = (km: number) =>
		Math.max(0, Math.min((corridor?.grid.nCols ?? 1) - 1, Math.floor((km * 1000) / colM)));
	const lerp = (a: number, b: number, u: number) => a + (b - a) * u;

	// Each new position joins a two-deep buffer with the time it arrived. The
	// marker is not placed on it: it is placed where the buffer says the device was
	// one fix interval ago, which is always BETWEEN two known positions.
	//
	// The previous version carried the marker forward at the last known speed and
	// pulled it onto each fix as that fix landed. Pulling is proportional to the
	// error, so it is hardest right after a fix and weakest just before the next
	// one: a 90 s capture of a car at 123 km/h had 67% of each second's travel
	// happening in its first half, a 2:1 speed swing once a second. followEngine.ts
	// states the rule this broke, in its own header: the camera never chases raw
	// fixes, it samples a buffer behind them, so it interpolates and never
	// extrapolates.
	$: if (positionT !== cur?.t || corridor !== lastCorridor) push(positionKm, positionT);

	function push(km: number, t: number): void {
		// A rebuild re-measures the device against a corridor that starts somewhere
		// else. Move everything already buffered into the new coordinates by the
		// caller's measured offset, so the change of frame is invisible and the
		// travel that happened during the rebuild still plays out as travel.
		if (corridor !== lastCorridor) {
			if (prev) prev = { ...prev, km: prev.km + rebaseKm };
			if (cur) cur = { ...cur, km: cur.km + rebaseKm };
			shownKm += rebaseKm;
			lastCorridor = corridor;
			settled = false;
			if (!t || t === cur?.t) return; // re-baseline only, no new fix
		}
		if (!t) return;
		if (cur) {
			const gap = t - cur.t;
			// A cut, not a move: place the marker and start a fresh pair, so the
			// interpolation never has to cross it.
			if (gap <= 0 || gap > GAP_MAX_MS) {
				prev = null;
				cur = { t, km };
				curFrameTs = -1;
				shownKm = km;
				return;
			}
			gaps = [...gaps.slice(-4), gap];
			const sorted = [...gaps].sort((a, b) => a - b);
			lagMs = Math.max(LAG_MIN_MS, Math.min(LAG_MAX_MS, sorted[sorted.length >> 1]));
		}
		prev = cur;
		cur = { t, km };
		curFrameTs = -1;
	}

	// A mode change lands on its window instead of easing in from the previous one.
	$: if (mode) settled = false;

	function frame(ts: number) {
		raf = requestAnimationFrame(frame);
		const dt = last ? Math.min(0.25, (ts - last) / 1000) : 0;
		last = ts;
		if (!corridor) return;

		// One clock. The device's own fix time, carried forward by rAF's stamp for
		// this frame, then read one interval back. Both ends of the interpolation
		// are now on the same timebase: the previous version stamped arrivals with
		// performance.now() at microtask time and sampled with performance.now()
		// again at callback time, so a long task or a dropped frame landed straight
		// on the marker as position error.
		if (cur && curFrameTs < 0) curFrameTs = ts;
		if (prev && cur && cur.t > prev.t) {
			const deviceNow = cur.t + (ts - curFrameTs);
			const u = Math.max(0, Math.min(1, (deviceNow - lagMs - prev.t) / (cur.t - prev.t)));
			shownKm = lerp(prev.km, cur.km, u);
		} else if (cur) {
			shownKm = cur.km;
		}

		const [t0, t1] = windowFor(shownKm, mode, sections, routeKm, followSpanKm, ANCHOR);
		const u = settled ? Math.min(1, dt * 6) : 1;
		km0 = lerp(km0, t0, u);
		km1 = lerp(km1, t1, u);
		settled = true;
		draw();
	}

	function draw() {
		if (!canvas || !ctx || !wrap || !corridor) return;
		const dpr = window.devicePixelRatio || 1;
		const cssW = wrap.clientWidth || 300;
		const cssH = (fill && wrap.clientHeight) || height;
		if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
			canvas.width = Math.round(cssW * dpr);
			canvas.height = Math.round(cssH * dpr);
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

		const px = ML;
		const py = MT;
		const pw = Math.max(20, cssW - ML - MR);
		const ph = Math.max(20, cssH - MT - MB);
		const span = km1 - km0 || 1;
		const X = (km: number) => px + ((km - km0) / span) * pw;
		const Y = (v: number) => py + ph * (1 - v / topKmh);

		ctx.fillStyle = '#1e1e1e';
		ctx.fillRect(0, 0, cssW, cssH);

		if (strip) {
			const c0 = (km0 / routeKm) * corridor.grid.nCols;
			const c1 = (km1 / routeKm) * corridor.grid.nCols;
			const sx = Math.max(0, c0);
			const sw = Math.min(corridor.grid.nCols, c1) - sx;
			if (sw > 0) {
				const dx = px + ((sx - c0) / (c1 - c0)) * pw;
				const dw = (sw / (c1 - c0)) * pw;
				ctx.imageSmoothingEnabled = dw < sw;
				ctx.drawImage(strip, sx, 0, sw, corridor.grid.nRows, dx, py, dw, ph);
				ctx.imageSmoothingEnabled = true;
			}
		}

		const nx = Math.max(px, Math.min(px + pw, X(shownKm)));
		ctx.fillStyle = 'rgba(10,10,12,0.42)';
		ctx.fillRect(px, py, nx - px, ph);

		// Section band: the one being travelled is lit, its neighbours are stubs.
		const here = sectionAtKm(sections, shownKm);
		const bandY = py - BAND_H - 6;
		sections.forEach((s, i) => {
			if (s.km1 <= km0 || s.km0 >= km1) return;
			const x0 = Math.max(px, X(s.km0));
			const x1 = Math.min(px + pw, X(s.km1));
			const cur = here != null && s.c0 === here.c0;
			ctx!.fillStyle = cur ? 'rgba(74,144,226,0.30)' : 'rgba(120,130,145,0.16)';
			ctx!.fillRect(x0, bandY, x1 - x0, BAND_H);
			if (cur) {
				// Progress through the section, not through its visible part: a long
				// section is clipped by the window and the two differ.
				const frac = Math.max(0, Math.min(1, (shownKm - s.km0) / Math.max(s.km1 - s.km0, 1e-6)));
				ctx!.fillStyle = 'rgba(74,144,226,0.55)';
				ctx!.fillRect(x0, bandY + BAND_H - 3, (x1 - x0) * frac, 3);
			}
			ctx!.strokeStyle = cur ? 'rgba(74,144,226,0.9)' : 'rgba(120,130,145,0.35)';
			ctx!.lineWidth = 1;
			ctx!.strokeRect(x0 + 0.5, bandY + 0.5, x1 - x0 - 1, BAND_H - 1);
			// "mid 50" needed explaining; the speed is the corridor's history for this
			// stretch, not anything the device did.
			const label = `${i + 1}/${sections.length} · ${s.km0.toFixed(1)}–${s.km1.toFixed(1)} km · usually ${s.vmax} km/h`;
			ctx!.font = cur ? '600 11px system-ui, sans-serif' : '11px system-ui, sans-serif';
			ctx!.fillStyle = cur ? '#cfe3fb' : '#8a93a1';
			ctx!.textAlign = 'center';
			ctx!.textBaseline = 'middle';
			if (x1 - x0 > ctx!.measureText(label).width + 14)
				ctx!.fillText(label, (x0 + x1) / 2, bandY + BAND_H / 2);
			else if (x1 - x0 > 30) ctx!.fillText(String(i + 1), (x0 + x1) / 2, bandY + BAND_H / 2);
		});

		ctx.font = '11px system-ui, sans-serif';
		for (const s of sections) {
			for (const k of [s.km0, s.km1]) {
				if (k <= km0 || k >= km1) continue;
				ctx.strokeStyle = 'rgba(240,166,64,0.55)';
				ctx.lineWidth = 1;
				ctx.setLineDash([4, 4]);
				ctx.beginPath();
				ctx.moveTo(X(k), py);
				ctx.lineTo(X(k), py + ph);
				ctx.stroke();
				ctx.setLineDash([]);
				ctx.fillStyle = 'rgba(240,166,64,0.9)';
				ctx.textAlign = 'left';
				ctx.textBaseline = 'top';
				ctx.fillText(`${k.toFixed(1)} km`, X(k) + 4, py + 3);
			}
		}

		// The corridor's own p50: the spine your line is read against. Broken where
		// there is no history rather than bridged across the hole.
		ctx.strokeStyle = 'rgba(127,212,232,0.75)';
		ctx.lineWidth = 1.3;
		ctx.setLineDash([4, 3]);
		ctx.beginPath();
		let started = false;
		for (let c = colOf(km0); c <= colOf(km1); c++) {
			if (corridor.stats.n[c] === 0) {
				started = false;
				continue;
			}
			const x = X(((c + 0.5) * colM) / 1000);
			const y = Y(corridor.stats.p50[c]);
			if (!started) {
				ctx.moveTo(x, y);
				started = true;
			} else ctx.lineTo(x, y);
		}
		ctx.stroke();
		ctx.setLineDash([]);

		if (predictionFromKm != null && predictionFromKm > km0 && predictionFromKm < km1) {
			ctx.strokeStyle = 'rgba(240,166,64,0.75)';
			ctx.lineWidth = 1.2;
			ctx.setLineDash([2, 4]);
			ctx.beginPath();
			ctx.moveTo(X(predictionFromKm), py);
			ctx.lineTo(X(predictionFromKm), py + ph);
			ctx.stroke();
			ctx.setLineDash([]);
			// The strip underneath is at its busiest right here, so the label needs a
			// plate to be legible, and the other side of the line when it would run
			// off the end of the plot.
			const text = 'predicted from here';
			ctx.textBaseline = 'bottom';
			const tw = ctx.measureText(text).width;
			const left = X(predictionFromKm) + 4;
			const tx = left + tw > px + pw ? X(predictionFromKm) - 4 - tw : left;
			const ty = py + ph - 6;
			ctx.fillStyle = 'rgba(20,20,20,0.72)';
			ctx.fillRect(tx - 3, ty - 11, tw + 6, 14);
			ctx.fillStyle = 'rgba(240,166,64,0.95)';
			ctx.textAlign = 'left';
			ctx.fillText(text, tx, ty);
		}

		ctx.strokeStyle = '#fff';
		ctx.lineWidth = 2;
		ctx.beginPath();
		let drawn = false;
		for (const p of trail) {
			if (p.km < km0 - 0.2 || p.km > shownKm) continue;
			const x = X(p.km);
			const y = Y(p.kmh);
			if (!drawn) {
				ctx.moveTo(x, y);
				drawn = true;
			} else ctx.lineTo(x, y);
		}
		if (drawn) ctx.lineTo(X(shownKm), Y(speedKmh));
		ctx.stroke();

		ctx.fillStyle = '#fff';
		ctx.beginPath();
		ctx.arc(X(shownKm), Y(speedKmh), 4.5, 0, Math.PI * 2);
		ctx.fill();
		ctx.strokeStyle = 'rgba(0,0,0,.8)';
		ctx.lineWidth = 1.2;
		ctx.stroke();

		ctx.strokeStyle = 'rgba(255,255,255,0.9)';
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(nx, py);
		ctx.lineTo(nx, py + ph);
		ctx.stroke();

		if (hoverKm != null && hoverKm > km0 && hoverKm < km1) {
			ctx.strokeStyle = 'rgba(255,255,255,0.35)';
			ctx.setLineDash([2, 3]);
			ctx.beginPath();
			ctx.moveTo(X(hoverKm), py);
			ctx.lineTo(X(hoverKm), py + ph);
			ctx.stroke();
			ctx.setLineDash([]);
		}

		ctx.strokeStyle = '#555';
		ctx.fillStyle = '#9e9e9e';
		ctx.lineWidth = 1;
		ctx.font = '10px system-ui, sans-serif';
		ctx.textAlign = 'center';
		ctx.textBaseline = 'top';
		const step =
			span > 30 ? 10 : span > 12 ? 5 : span > 6 ? 2 : span > 2.5 ? 1 : span > 1 ? 0.5 : 0.2;
		for (let k = Math.ceil(km0 / step) * step; k < km1; k += step) {
			const x = X(k);
			ctx.beginPath();
			ctx.moveTo(x, py + ph);
			ctx.lineTo(x, py + ph + 3);
			ctx.stroke();
			ctx.fillText(step < 1 ? k.toFixed(1) : String(Math.round(k)), x, py + ph + 5);
		}
		ctx.textAlign = 'right';
		ctx.textBaseline = 'middle';
		// Ticks every `step`, and then the top of the axis whatever it is. The plain
		// loop stopped below topKmh unless topKmh happened to be a multiple of the
		// step, so the number the whole strip is scaled against was the one number
		// never written down. A regular tick within half a step of the top is
		// dropped instead of drawn on top of it.
		const vStep = topKmh > 200 ? 50 : topKmh > 100 ? 20 : topKmh > 40 ? 10 : topKmh > 12 ? 5 : 2;
		const ticks: number[] = [];
		for (let v = 0; v <= topKmh - vStep * 0.5; v += vStep) ticks.push(v);
		ticks.push(topKmh);
		for (const v of ticks) {
			const y = Y(v);
			ctx.beginPath();
			ctx.moveTo(px - 3, y);
			ctx.lineTo(px, y);
			ctx.stroke();
			ctx.fillText(String(Math.round(v)), px - 5, y);
		}
		ctx.save();
		ctx.translate(12, py + ph / 2);
		ctx.rotate(-Math.PI / 2);
		ctx.textAlign = 'center';
		ctx.fillText('km/h', 0, 0);
		ctx.restore();
	}

	function onMove(e: PointerEvent) {
		if (!canvas || !corridor) return;
		const r = canvas.getBoundingClientRect();
		const pw = r.width - ML - MR;
		const u = (e.clientX - r.left - ML) / pw;
		hoverKm = u < 0 || u > 1 ? null : km0 + u * (km1 - km0);
	}

	onMount(() => {
		if (!canvas) return;
		ctx = canvas.getContext('2d');
		raf = requestAnimationFrame(frame);
	});
	onDestroy(() => {
		if (raf) cancelAnimationFrame(raf);
	});

	$: hoverCol = hoverKm != null && corridor ? colOf(hoverKm) : null;
</script>

<div class="flyby" class:fill bind:this={wrap}>
	<canvas
		bind:this={canvas}
		style={fill ? '' : `height: ${height}px`}
		on:pointermove={onMove}
		on:pointerleave={() => (hoverKm = null)}
	></canvas>
	{#if hoverKm != null && hoverCol != null && corridor}
		<div class="tip">
			<b>{hoverKm.toFixed(2)} km</b>
			{#if corridor.stats.n[hoverCol] > 0}
				<span class="k">p10/p50/p90</span>
				<b
					>{corridor.stats.p10[hoverCol].toFixed(0)} / {corridor.stats.p50[hoverCol].toFixed(0)} / {corridor.stats.p90[
						hoverCol
					].toFixed(0)}</b
				>
				km/h
				<span class="k">· n</span> <b>{corridor.stats.n[hoverCol].toLocaleString()}</b>
			{:else}
				<span class="k">no traversal history at this position</span>
			{/if}
		</div>
	{/if}
	{#if !corridor}
		<p class="hint">No corridor yet: the device has to move before there is one.</p>
	{/if}
</div>

<style>
	.flyby {
		position: relative;
		width: 100%;
	}
	.flyby.fill {
		flex: 1;
		min-height: 0;
	}
	.flyby.fill canvas {
		height: 100%;
	}
	canvas {
		display: block;
		width: 100%;
		border-radius: 4px;
		background: #1e1e1e;
	}
	.tip {
		position: absolute;
		left: 52px;
		bottom: 34px;
		pointer-events: none;
		background: rgba(8, 8, 10, 0.94);
		border: 1px solid #3a3a3a;
		border-radius: 4px;
		padding: 4px 8px;
		font-size: 11.5px;
		white-space: nowrap;
	}
	.tip .k {
		color: #666;
	}
	.hint {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		margin: 0;
		color: #888;
		font-size: 12px;
	}
</style>
