<script lang="ts">
	/**
	 * The route-analysis corridor as a window that moves with the device.
	 *
	 * Draws a slice of the baked strip (one drawImage of a source rect) when an
	 * input changes and on every frame while the marker or the window is moving,
	 * with the corridor's p50 as a spine, the device's own recent speed over it, and
	 * a band naming the section being travelled. The window eases toward its target
	 * rather than snapping, so a section boundary reads as a camera move.
	 *
	 * Nothing is drawn ahead of the marker from the device's own run: live, that
	 * data does not exist yet. Ahead is history (p50) and, when the caller supplies
	 * one, the predicted path's corridor, which starts at `predictionFromKm`.
	 */
	import { onMount, onDestroy } from 'svelte';
	import {
		ANCHOR,
		FOLLOW_SPAN_KM,
		MIN_SPAN_KM,
		SPEED_EDGES,
		TICK_MIN_PX,
		TICK_STEPS_KM,
		WHEEL_ZOOM,
		bucketAt,
		sectionAtKm,
		shareBelow,
		windowFor,
		zoomedSpan,
		type Corridor,
		type Section
	} from '$lib/components/stats/flyby';
	import { cssColour, themeVersion } from '$lib/theme';
	import { SPEED_MARK_STYLE, speedMarkLines } from '$lib/shared/speedMarks';
	import { tipLeft } from '$lib/components/stats/routeChart';
	import type { Playback } from '$lib/utils/flybyPlayback';
	import { wheelPixels } from '$lib/utils/wheel';

	type TrailPoint = { km: number; kmh: number; ts?: number };

	export let corridor: Corridor | null = null;
	export let strip: HTMLCanvasElement | null = null;
	export let sections: Section[] = [];
	/**
	 * Live position as distance along the corridor, km, or null for no cursor.
	 *
	 * A planned route has no device on it: there is nothing to pin, nothing to
	 * shade behind and no section being travelled. Null draws the corridor alone,
	 * which is what route-analysis wants from the same component.
	 */
	export let positionKm: number | null = 0;
	export let speedKmh = 0;
	/**
	 * The live cursor's smooth sampler (flybyPlayback.ts). Set, the marker, the dot
	 * and the Follow window take its sample once per frame and positionKm/speedKmh
	 * only say that there is a cursor; null draws positionKm/speedKmh as given (a
	 * recorded trip's cursor, which the caller already drives).
	 */
	export let playback: Playback | null = null;
	/** Speeds (km/h) marked across the plot. */
	export let speedMarks: number[] = [];
	/** The device's own fixes: distance along the corridor, speed and, for a trip, epoch ms. */
	export let trail: TrailPoint[] = [];
	/** Speed for the columns with no history, by km: a planned route's OSRM estimate. */
	export let gapSpeed: { km: number; kmh: number }[] = [];
	/** Where the corridor stops being history and becomes prediction, km; null = all history. */
	export let predictionFromKm: number | null = null;
	export let mode: 'follow' | 'section' | 'whole' = 'section';
	export let followSpanKm = FOLLOW_SPAN_KM;
	export let height = 260;
	/** Take the height of the slot instead of `height`: on a phone the fixed
	    box leaves most of the screen empty. */
	export let fill = false;
	/**
	 * Press and drag on the plot: the km under the pointer, `start` on the press.
	 * With it set, a plain drag scrubs and Shift+drag pans a zoomed chart.
	 */
	export let onpick: ((km: number, start: boolean) => void) | null = null;

	const ML = 46;
	/** Holds the speed marks' numbers. */
	const MR = SPEED_MARK_STYLE.margin;
	const MT = 40;
	const MB = 26;
	const BAND_H = 22;

	let wrap: HTMLDivElement | null = null;
	let canvas: HTMLCanvasElement | null = null;
	let ctx: CanvasRenderingContext2D | null = null;
	let raf = 0;
	let last = 0;
	let km0 = 0;
	let km1 = 1;
	let settled = false;
	/** Bindable: the parent links it to the map marker (route-analysis does). */
	export let hoverKm: number | null = null;
	/** Identity of the route on screen; the zoom resets only when it changes. */
	export let routeKey = '';
	/** Where the marker and the dot are drawn: the playback's sample, else the props. */
	let shownKm = 0;
	let shownKmh = 0;

	$: routeKm = corridor?.routeKm ?? 0;
	/** Axis km of the corridor's column 0: the live corridor lies on the feed's distance. */
	$: org = corridor?.originKm ?? 0;
	/** The sections on the corridor's own km, which windowFor clamps against. */
	$: localSections = org
		? sections.map((s) => ({ ...s, km0: s.km0 - org, km1: s.km1 - org }))
		: sections;
	$: topKmh = corridor?.topKmh ?? 1;
	$: colM = corridor?.colM ?? 20;

	const colOf = (km: number) =>
		Math.max(0, Math.min((corridor?.grid.nCols ?? 1) - 1, Math.floor(((km - org) * 1000) / colM)));
	const lerp = (a: number, b: number, u: number) => a + (b - a) * u;

	/** gapSpeed at a distance: the entry whose km is nearest, or null past its ends. */
	function gapSpeedAt(km: number): number | null {
		const g = gapSpeed;
		if (!g.length || km < g[0].km - 0.05 || km > g[g.length - 1].km + 0.05) return null;
		let lo = 0;
		let hi = g.length - 1;
		while (hi - lo > 1) {
			const mid = (lo + hi) >> 1;
			if (g[mid].km <= km) lo = mid;
			else hi = mid;
		}
		return Math.abs(g[lo].km - km) <= Math.abs(g[hi].km - km) ? g[lo].kmh : g[hi].kmh;
	}

	/** Canvas colours, read once per mode: a probe per call is too dear for a draw. */
	const colours = new Map<string, string>();
	function colour(name: string): string {
		let c = colours.get(name);
		if (!c) colours.set(name, (c = cssColour(name, wrap ?? undefined)));
		return c;
	}
	$: if ($themeVersion !== undefined) colours.clear();

	// A mode change lands on its window instead of easing in from the previous one.
	$: if (mode) settled = false;

	/** Window ends within this share of the span of their target count as there. */
	const SETTLE = 1e-4;

	/** Schedules a frame; the arguments are the inputs it was called for. */
	function wake(..._inputs: unknown[]): void {
		if (!raf && ctx) raf = requestAnimationFrame(frame);
	}

	function frame(ts: number) {
		raf = 0;
		const dt = last ? Math.min(0.25, (ts - last) / 1000) : 0;
		last = ts;
		if (!corridor) {
			last = 0;
			return;
		}

		// The playback samples the fixes a lag behind the stream: between two known
		// fixes, at a steady rate, holding at the newest when the stream stops.
		const smp = playback && positionKm != null ? playback.sample(performance.now()) : null;
		let moving = false;
		if (smp) {
			shownKm = smp.x;
			shownKmh = smp.kmh;
			moving = !smp.settled;
		} else {
			shownKm = positionKm ?? 0;
			shownKmh = speedKmh;
		}

		const [t0, t1] =
			view && mode === 'whole'
				? view
				: mode === 'whole'
					? [org, org + routeKm]
					: ((w) => [w[0] + org, w[1] + org])(
							windowFor(shownKm - org, mode, localSections, routeKm, followSpanKm, ANCHOR)
						);
		// A followed cursor already moves smoothly: easing the window after it would
		// only put the cursor off its anchor by the lag of the ease.
		const u = settled && !(smp && mode === 'follow') ? Math.min(1, dt * 6) : 1;
		km0 = lerp(km0, t0, u);
		km1 = lerp(km1, t1, u);
		settled = true;
		const eps = Math.abs(t1 - t0) * SETTLE || 1e-6;
		const easing = Math.abs(km0 - t0) > eps || Math.abs(km1 - t1) > eps;
		if (!easing) [km0, km1] = [t0, t1];
		draw();
		if (moving || easing) raf = requestAnimationFrame(frame);
		else last = 0;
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

		ctx.fillStyle = colour('--km-surface-sunk');
		ctx.fillRect(0, 0, cssW, cssH);

		if (strip) {
			// Columns sit on a fixed km lattice, so a sliding or panned window must
			// not resample them at a new phase each frame. Magnified, whole source
			// columns are drawn at their own km edges; minified, the window's start is
			// read at a whole-pixel step of km.
			const n = corridor.grid.nCols;
			const colKm = routeKm / n;
			const pxPerCol = pw / (span / colKm);
			let s0: number;
			let s1: number;
			let k0: number;
			let k1: number;
			// Source columns count from the corridor's own origin; k0/k1 are axis km.
			const l0 = km0 - org;
			if (pxPerCol >= 1) {
				s0 = Math.max(0, Math.floor(l0 / colKm));
				s1 = Math.min(n, Math.ceil((km1 - org) / colKm));
			} else {
				const kmPerPx = span / pw;
				const q0 = Math.round(l0 / kmPerPx) * kmPerPx;
				s0 = Math.max(0, q0 / colKm);
				s1 = Math.min(n, (q0 + span) / colKm);
			}
			k0 = org + s0 * colKm;
			k1 = org + s1 * colKm;
			if (s1 > s0) {
				ctx.save();
				ctx.beginPath();
				ctx.rect(px, py, pw, ph);
				ctx.clip();
				ctx.imageSmoothingEnabled = pxPerCol < 1;
				ctx.drawImage(strip, s0, 0, s1 - s0, corridor.grid.nRows, X(k0), py, X(k1) - X(k0), ph);
				ctx.restore();
			}
		}

		const hasCursor = positionKm != null;
		const nx = Math.max(px, Math.min(px + pw, X(shownKm)));
		if (hasCursor) {
			ctx.fillStyle = colour('--km-chart-shade');
			ctx.fillRect(px, py, nx - px, ph);
		}

		// The marked speeds, under every other line. Their numbers stand at the right
		// end: the left axis is for the speeds that move, and the two would collide.
		ctx.strokeStyle = colour(SPEED_MARK_STYLE.line);
		ctx.fillStyle = colour(SPEED_MARK_STYLE.text);
		ctx.lineWidth = 1;
		ctx.font = `${SPEED_MARK_STYLE.fontPx}px system-ui, sans-serif`;
		ctx.textAlign = 'left';
		ctx.textBaseline = 'middle';
		for (const m of speedMarkLines(speedMarks, 0, topKmh, Y)) {
			ctx.beginPath();
			ctx.moveTo(px, m.y);
			ctx.lineTo(px + pw + SPEED_MARK_STYLE.overshoot, m.y);
			ctx.stroke();
			if (m.numbered) ctx.fillText(String(m.kmh), px + pw + SPEED_MARK_STYLE.textX, m.y);
		}

		// Section band: the one being travelled is lit, its neighbours are stubs.
		// With no cursor nothing is being travelled, so none of them is lit.
		const here = hasCursor ? sectionAtKm(sections, shownKm) : null;
		const bandY = py - BAND_H - 6;
		sections.forEach((s, i) => {
			if (s.km1 <= km0 || s.km0 >= km1) return;
			const x0 = Math.max(px, X(s.km0));
			const x1 = Math.min(px + pw, X(s.km1));
			const cur = here != null && s.c0 === here.c0;
			ctx!.fillStyle = cur ? colour('--km-chart-section') : colour('--km-chart-section-rest');
			ctx!.fillRect(x0, bandY, x1 - x0, BAND_H);
			if (cur) {
				// Progress through the section, not through its visible part: a long
				// section is clipped by the window and the two differ.
				const frac = Math.max(0, Math.min(1, (shownKm - s.km0) / Math.max(s.km1 - s.km0, 1e-6)));
				ctx!.fillStyle = colour('--km-chart-section-done');
				ctx!.fillRect(x0, bandY + BAND_H - 3, (x1 - x0) * frac, 3);
			}
			ctx!.strokeStyle = cur
				? colour('--km-chart-section-line')
				: colour('--km-chart-section-rest-line');
			ctx!.lineWidth = 1;
			ctx!.strokeRect(x0 + 0.5, bandY + 0.5, x1 - x0 - 1, BAND_H - 1);
			// "mid 50" needed explaining; the speed is the corridor's history for this
			// stretch, not anything the device did.
			const label = `${i + 1}/${sections.length} · ${s.km0.toFixed(1)}–${s.km1.toFixed(1)} km · usually ${s.vmax} km/h`;
			ctx!.font = cur ? '600 11px system-ui, sans-serif' : '11px system-ui, sans-serif';
			ctx!.fillStyle = cur
				? colour('--km-chart-section-label')
				: colour('--km-chart-section-rest-label');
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
				ctx.strokeStyle = colour('--km-chart-split');
				ctx.lineWidth = 1;
				ctx.setLineDash([4, 4]);
				ctx.beginPath();
				ctx.moveTo(X(k), py);
				ctx.lineTo(X(k), py + ph);
				ctx.stroke();
				ctx.setLineDash([]);
				ctx.fillStyle = colour('--km-chart-split-label');
				ctx.textAlign = 'left';
				ctx.textBaseline = 'top';
				ctx.fillText(`${k.toFixed(1)} km`, X(k) + 4, py + 3);
			}
		}

		// The corridor's p10 / p90 (faint) and p50, broken where there is no history.
		const spines: [Float32Array, string, number, number[]][] = [
			[corridor.stats.p10, colour('--km-chart-spine-faint'), 1, [2, 4]],
			[corridor.stats.p90, colour('--km-chart-spine-faint'), 1, [2, 4]],
			[corridor.stats.p50, colour('--km-chart-spine'), 1.3, [4, 3]]
		];
		for (const [q, style, width, dash] of spines) {
			ctx.strokeStyle = style;
			ctx.lineWidth = width;
			ctx.setLineDash(dash);
			ctx.beginPath();
			let started = false;
			for (let c = colOf(km0), c1 = colOf(km1); c <= c1; c++) {
				if (corridor.stats.n[c] === 0) {
					started = false;
					continue;
				}
				const x = X(org + ((c + 0.5) * colM) / 1000);
				const y = Y(q[c]);
				if (!started) {
					ctx.moveTo(x, y);
					started = true;
				} else ctx.lineTo(x, y);
			}
			ctx.stroke();
		}

		// The holes in the spine, filled from gapSpeed where it has a value.
		if (gapSpeed.length) {
			ctx.strokeStyle = colour('--km-chart-gap');
			ctx.beginPath();
			let on = false;
			for (let c = colOf(km0), c1 = colOf(km1); c <= c1; c++) {
				const km = org + ((c + 0.5) * colM) / 1000;
				const kmh = corridor.stats.n[c] === 0 ? gapSpeedAt(km) : null;
				if (kmh == null) {
					on = false;
					continue;
				}
				if (!on) {
					ctx.moveTo(X(km), Y(kmh));
					on = true;
				} else ctx.lineTo(X(km), Y(kmh));
			}
			ctx.stroke();
		}
		ctx.setLineDash([]);

		if (predictionFromKm != null && predictionFromKm > km0 && predictionFromKm < km1) {
			ctx.strokeStyle = colour('--km-chart-predicted');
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
			ctx.fillStyle = colour('--km-chart-plate');
			ctx.fillRect(tx - 3, ty - 11, tw + 6, 14);
			ctx.fillStyle = colour('--km-chart-predicted-label');
			ctx.textAlign = 'left';
			ctx.fillText(text, tx, ty);
		}

		ctx.strokeStyle = colour('--km-text-strong');
		ctx.lineWidth = 2;
		ctx.beginPath();
		let drawn = false;
		// No cursor: a recorded run is all behind us, so all of it is drawn.
		const trailEndKm = hasCursor ? shownKm : Infinity;
		for (const p of trail) {
			if (p.km < km0 - 0.2 || p.km > trailEndKm) continue;
			const x = X(p.km);
			const y = Y(p.kmh);
			if (!drawn) {
				ctx.moveTo(x, y);
				drawn = true;
			} else ctx.lineTo(x, y);
		}
		if (drawn && hasCursor) ctx.lineTo(X(shownKm), Y(shownKmh));
		ctx.stroke();

		// The device's own speed as a dot and, beside it on a backing so the heatmap
		// cannot hide it, a label.
		const g = ctx;
		const speedDot = (km: number, kmh: number) => {
			g.fillStyle = colour('--km-text-strong');
			g.beginPath();
			g.arc(X(km), Y(kmh), 4.5, 0, Math.PI * 2);
			g.fill();
			g.strokeStyle = colour('--km-chart-halo');
			g.lineWidth = 1.2;
			g.stroke();
			const label = `${Math.round(kmh)} km/h`;
			g.font = '600 12px system-ui, sans-serif';
			const lw = g.measureText(label).width + 8;
			const lx = X(km) + 8 + lw > px + pw ? X(km) - 8 - lw : X(km) + 8;
			const ly = Math.max(py, Math.min(py + ph - 16, Y(kmh) - 8));
			g.fillStyle = colour('--km-chart-plate');
			g.fillRect(lx, ly, lw, 16);
			g.fillStyle = colour('--km-text-strong');
			g.textAlign = 'left';
			g.textBaseline = 'middle';
			g.fillText(label, lx + 4, ly + 8);
		};

		if (hasCursor) {
			speedDot(shownKm, shownKmh);

			ctx.strokeStyle = colour('--km-chart-guide-85');
			ctx.lineWidth = 1;
			ctx.beginPath();
			ctx.moveTo(nx, py);
			ctx.lineTo(nx, py + ph);
			ctx.stroke();
		}

		if (hoverKm != null && hoverKm > km0 && hoverKm < km1) {
			ctx.strokeStyle = colour('--km-chart-guide-35');
			ctx.setLineDash([2, 3]);
			ctx.beginPath();
			ctx.moveTo(X(hoverKm), py);
			ctx.lineTo(X(hoverKm), py + ph);
			ctx.stroke();
			// Two horizontal guides: the cursor's bucket (brighter) and the white line's value.
			const guide = (v: number, stroke: string) => {
				ctx!.strokeStyle = stroke;
				ctx!.beginPath();
				ctx!.moveTo(px, Y(v));
				ctx!.lineTo(px + pw, Y(v));
				ctx!.stroke();
			};
			if (hoverKmh != null) guide(hoverKmh, colour('--km-chart-guide-25'));
			if (hoverV != null)
				guide(
					hoverBucket ? (hoverBucket.lo + hoverBucket.hi) / 2 : hoverV,
					colour('--km-chart-guide-60')
				);
			ctx.setLineDash([]);
			if (hoverKmh != null) speedDot(hoverKm, hoverKmh);
		}

		ctx.strokeStyle = colour('--km-border-strong');
		ctx.fillStyle = colour('--km-text-muted');
		ctx.lineWidth = 1;
		ctx.font = '10px system-ui, sans-serif';
		ctx.textAlign = 'center';
		ctx.textBaseline = 'top';
		// The finest step that keeps labels TICK_MIN_PX apart at this plot width.
		const step =
			TICK_STEPS_KM.find((st) => (st / span) * pw >= TICK_MIN_PX) ??
			TICK_STEPS_KM[TICK_STEPS_KM.length - 1];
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
		// The axis carries the two ends and the two speeds actually drawn on the
		// chart, and nothing else. A ruler of evenly spaced numbers says the same
		// thing at every height; these say where the white line is and where the red
		// spine is, which is the comparison the whole chart exists to make. Each is
		// drawn in its own colour so the number and the line it belongs to match.
		// Which column the red mark reads: the device when there is one, otherwise
		// wherever the pointer is. On a planned route that makes the axis answer
		// "what does this corridor usually do here" as you move along it.
		const refKm = hasCursor ? shownKm : hoverKm;
		const hereCol = refKm != null ? colOf(refKm) : null;
		const hereP50 =
			hereCol != null && corridor.stats.n[hereCol] > 0 ? corridor.stats.p50[hereCol] : null;
		const marks: { v: number; c: string; w: boolean }[] = [
			{ v: 0, c: colour('--km-text-cool-faint'), w: false },
			{ v: topKmh, c: colour('--km-text-cool-faint'), w: false }
		];
		// The device's speed before the corridor's p50: on a collision it is the one kept.
		const ownKmh = hasCursor ? shownKmh : (hoverKmh ?? 0);
		if (ownKmh > 0) marks.push({ v: ownKmh, c: colour('--km-text-strong'), w: true });
		if (hereP50 != null) marks.push({ v: hereP50, c: colour('--km-chart-usual'), w: true });

		// Earlier in the list wins a collision: 0 and topKmh are the scale and must stay.
		const MIN_GAP = 13;
		const placedY: number[] = [];
		for (const m of marks) {
			const y = Y(m.v);
			if (placedY.some((d) => Math.abs(d - y) < MIN_GAP)) continue;
			placedY.push(y);
			ctx.strokeStyle = m.c;
			ctx.fillStyle = m.c;
			ctx.beginPath();
			ctx.moveTo(px - (m.w ? 5 : 3), y);
			ctx.lineTo(px, y);
			ctx.stroke();
			ctx.font = m.w ? '600 10px system-ui, sans-serif' : '10px system-ui, sans-serif';
			ctx.fillText(String(Math.round(m.v)), px - 6, y);
		}
		ctx.font = '10px system-ui, sans-serif';
		ctx.strokeStyle = colour('--km-line-soft');
		ctx.fillStyle = colour('--km-chart-axis-label');
		ctx.save();
		ctx.translate(12, py + ph / 2);
		ctx.rotate(-Math.PI / 2);
		ctx.textAlign = 'center';
		ctx.fillText('km/h', 0, 0);
		ctx.restore();
	}

	function onMove(e: PointerEvent) {
		if (!canvas || !corridor) return;
		if (touches.has(e.pointerId)) {
			touches.set(e.pointerId, e.clientX);
			if (pinch) {
				pinchStep();
				return;
			}
		}
		const r = canvas.getBoundingClientRect();
		const pw = r.width - ML - MR;
		if (drag) {
			const dkm = -((e.clientX - drag.x) / pw) * (drag.k1 - drag.k0);
			view = clampView(drag.k0 + dkm, drag.k1 + dkm);
			hoverKm = null;
			return;
		}
		pointerX = e.clientX;
		hoverKm = kmAt(e, scrubbing);
		if (scrubbing && hoverKm != null) onpick?.(hoverKm, false);
		if (scrubbing) wakeEdge();
		const w = (e.clientY - r.top - MT) / Math.max(20, r.height - MT - MB);
		hoverV = w < 0 || w > 1 ? null : topKmh * (1 - w);
	}

	// ── Zoom and pan ─────────────────────────────────────────────────────────
	// Wheel zooms around the pointer, drag pans, double-click shows the whole
	// corridor again. With a cursor the window follows the device, so the wheel
	// scales the followed span instead.
	/** The zoomed km window; null = the mode's own window. */
	export let view: [number, number] | null = null;
	let drag: { x: number; k0: number; k1: number } | null = null;
	// A new route drops the zoom; a corridor rebuilt for the same route (each
	// route-stats chunk arriving) keeps it.
	$: if (routeKey !== lastRouteKey) {
		lastRouteKey = routeKey;
		view = null;
	}
	let lastRouteKey = '';

	function clampView(k0: number, k1: number): [number, number] | null {
		const span = k1 - k0;
		if (span >= routeKm) return null;
		const a = Math.max(0, Math.min(routeKm - span, k0));
		return [a, a + span];
	}

	function onWheel(e: WheelEvent) {
		if (!canvas || !corridor || routeKm <= 0) return;
		e.preventDefault();
		const d = wheelPixels(e, canvas.getBoundingClientRect().width);
		const dx = e.shiftKey ? d.dx || d.dy : Math.abs(d.dx) > Math.abs(d.dy) ? d.dx : 0;
		if (dx) {
			if (!view || positionKm != null) return;
			const w = canvas.getBoundingClientRect().width - ML - MR;
			const dkm = (dx / w) * (view[1] - view[0]);
			view = clampView(view[0] + dkm, view[1] + dkm);
			return;
		}
		zoomBy(Math.exp(d.dy * WHEEL_ZOOM), e.clientX);
	}

	/** Scale the km window by `f` (<1 zooms in) around the km under `clientX`; a followed device scales the followed span instead. */
	function zoomBy(f: number, clientX: number) {
		if (!canvas || !corridor || routeKm <= 0) return;
		if (positionKm != null) {
			followSpanKm = zoomedSpan(followSpanKm, f, routeKm);
			return;
		}
		const r = canvas.getBoundingClientRect();
		const u = Math.max(0, Math.min(1, (clientX - r.left - ML) / (r.width - ML - MR)));
		const [a, b] = view ?? [km0, km1];
		const at = a + u * (b - a);
		const span = Math.max(MIN_SPAN_KM, Math.min(routeKm, (b - a) * f));
		view = clampView(at - u * span, at - u * span + span);
	}

	// Two touches: the distance between them scales the window around their
	// midpoint, the midpoint's drift pans it. Applied per move, so the km under
	// the fingers stays under the fingers.
	const touches = new Map<number, number>();
	let pinch: { d: number; x: number } | null = null;
	let lastTap = { t: 0, x: 0, y: 0 };

	function pinchStep() {
		if (!canvas || !pinch || touches.size < 2) return;
		const [p, q] = [...touches.values()];
		const d = Math.abs(p - q);
		const x = (p + q) / 2;
		if (pinch.d > 0 && d > 0) {
			if (view && positionKm == null) {
				const w = canvas.getBoundingClientRect().width - ML - MR;
				const dkm = -((x - pinch.x) / w) * (view[1] - view[0]);
				view = clampView(view[0] + dkm, view[1] + dkm);
			}
			zoomBy(pinch.d / d, x);
		}
		pinch = { d, x };
	}

	let scrubbing = false;

	// ── Edge scroll ──────────────────────────────────────────────────────────
	// Scrubbing a zoomed chart with the pointer at or past the plot's left/right
	// edge scrolls `view` that way, so a long trip can be followed without letting
	// go. Same guard as the drag pan: a zoom window, and no device owning the window.
	/** The pointer this close to an edge, px inside it, already scrolls. */
	const EDGE_ZONE_PX = 12;
	/** Cap on how far past the zone counts, in zones. */
	const EDGE_OVER_MAX = 6;
	/** Windows per second at the edge itself; grows linearly with the distance past the zone start. */
	const EDGE_RATE = 0.25;
	let pointerX = 0;
	let edgeRaf = 0;
	let edgeLast = 0;

	/** Signed scroll in windows per second for a pointer `d` px from the plot's left edge. */
	function edgeRate(d: number, pw: number): number {
		const over = (v: number) => Math.min(EDGE_OVER_MAX, (EDGE_ZONE_PX - v) / EDGE_ZONE_PX);
		if (d < EDGE_ZONE_PX) return -EDGE_RATE * over(d);
		if (d > pw - EDGE_ZONE_PX) return EDGE_RATE * over(pw - d);
		return 0;
	}

	function wakeEdge() {
		if (!edgeRaf && scrubbing && view && positionKm == null)
			edgeRaf = requestAnimationFrame(edgeFrame);
	}

	function edgeFrame(ts: number) {
		edgeRaf = 0;
		const dt = edgeLast ? Math.min(0.1, (ts - edgeLast) / 1000) : 0;
		edgeLast = ts;
		if (!canvas || !corridor || !scrubbing || !view || positionKm != null) {
			edgeLast = 0;
			return;
		}
		const r = canvas.getBoundingClientRect();
		const pw = r.width - ML - MR;
		const d = pointerX - r.left - ML;
		const rate = edgeRate(d, pw);
		if (!rate) {
			edgeLast = 0;
			return;
		}
		const [a, b] = view;
		const dkm = rate * dt * (b - a);
		const next = clampView(a + dkm, b + dkm);
		if (next && (next[0] !== a || next[1] !== b)) {
			view = next;
			// The drawn window eases toward `view`; the pick follows the target, not the lag.
			const u = Math.max(0, Math.min(1, d / pw));
			hoverKm = next[0] + u * (next[1] - next[0]);
			onpick?.(hoverKm, false);
		}
		edgeRaf = requestAnimationFrame(edgeFrame);
	}

	function endPointer(e?: PointerEvent) {
		if (e) touches.delete(e.pointerId);
		if (touches.size < 2) pinch = null;
		drag = null;
		scrubbing = false;
		edgeLast = 0;
		if (edgeRaf) cancelAnimationFrame(edgeRaf);
		edgeRaf = 0;
	}

	/** The km under a pointer event; outside the plot null, or the nearer end with `clamp`. */
	function kmAt(e: PointerEvent, clamp = false): number | null {
		if (!canvas) return null;
		const r = canvas.getBoundingClientRect();
		let u = (e.clientX - r.left - ML) / (r.width - ML - MR);
		if (clamp) u = Math.max(0, Math.min(1, u));
		return u < 0 || u > 1 ? null : km0 + u * (km1 - km0);
	}

	function onDown(e: PointerEvent) {
		if (e.pointerType === 'touch') {
			touches.set(e.pointerId, e.clientX);
			(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
			if (touches.size === 2) {
				const [p, q] = [...touches.values()];
				pinch = { d: Math.abs(p - q), x: (p + q) / 2 };
				drag = null;
				scrubbing = false;
				hoverKm = null;
				return;
			}
			if (touches.size > 2) return;
			const now = e.timeStamp;
			if (now - lastTap.t < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
				view = null;
				lastTap.t = 0;
			} else lastTap = { t: now, x: e.clientX, y: e.clientY };
		}
		if (onpick && !e.shiftKey) {
			const km = kmAt(e);
			if (km == null) return;
			scrubbing = true;
			pointerX = e.clientX;
			(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
			onpick(km, true);
			return;
		}
		if (!view || positionKm != null) return;
		drag = { x: e.clientX, k0: view[0], k1: view[1] };
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}

	let resize: ResizeObserver | null = null;
	onMount(() => {
		if (!canvas) return;
		ctx = canvas.getContext('2d');
		resize = new ResizeObserver(() => wake());
		if (wrap) resize.observe(wrap);
		wake();
	});
	onDestroy(() => {
		if (raf) cancelAnimationFrame(raf);
		if (edgeRaf) cancelAnimationFrame(edgeRaf);
		resize?.disconnect();
	});

	$: hoverCol = hoverKm != null && corridor ? colOf(hoverKm) : null;
	$: hoverCdf = hoverCol != null && corridor ? (corridor.stats.cdf[hoverCol] ?? null) : null;
	$: edges = corridor?.edges ?? SPEED_EDGES;
	/** The heatmap's speed bucket under the pointer's height, with this position's history for it. */
	$: hoverBucket = hoverV != null && hoverCdf ? bucketAt(hoverCdf, edges, hoverV) : null;
	/** Share of this position's history below the white line's value at the pointer's km. */
	$: driveBelow = hoverKmh != null && hoverCdf ? shareBelow(hoverCdf, edges, hoverKmh) : null;
	const pct = (f: number) => `${Math.round(f * 100)} %`;
	/** Speed under the pointer, km/h. */
	let hoverV: number | null = null;
	let wrapW = 0;
	let tipW = 0;
	let tipH = 0;
	// Over hoverKm, not the pointer: the parent sets it too (route analysis, from the map).
	$: tipAt = {
		left: tipLeft(
			hoverKm == null
				? 0
				: ML + ((hoverKm - km0) / (km1 - km0 || 1)) * Math.max(20, wrapW - ML - MR),
			tipW,
			wrapW
		),
		top: (MT - tipH) / 2
	};
	// Without a cursor the whole trail is drawn, so the pointer reads it too.
	$: hoverKmh = positionKm == null && hoverKm != null ? trailAt(trail, hoverKm, 'kmh') : null;
	$: hoverTs = positionKm == null && hoverKm != null ? trailAt(trail, hoverKm, 'ts') : null;
	$: wake(
		speedMarks,
		corridor,
		strip,
		sections,
		positionKm,
		speedKmh,
		playback,
		trail,
		gapSpeed,
		predictionFromKm,
		mode,
		followSpanKm,
		height,
		fill,
		hoverKm,
		hoverV,
		hoverBucket,
		hoverKmh,
		view,
		$themeVersion
	);

	/** Trail value at `km`, linear between the two fixes around it; null off its ends or without the field. */
	function trailAt(t: TrailPoint[], km: number, key: 'kmh' | 'ts'): number | null {
		if (t.length < 2 || km < t[0].km || km > t[t.length - 1].km) return null;
		let lo = 0;
		let hi = t.length - 1;
		while (hi - lo > 1) {
			const mid = (lo + hi) >> 1;
			if (t[mid].km <= km) lo = mid;
			else hi = mid;
		}
		const a = t[lo][key];
		const b = t[hi][key];
		if (a == null || b == null) return null;
		const d = t[hi].km - t[lo].km;
		return d > 0 ? a + ((km - t[lo].km) / d) * (b - a) : a;
	}
</script>

<div class="flyby" class:fill bind:this={wrap} bind:clientWidth={wrapW}>
	<canvas
		bind:this={canvas}
		style={fill ? '' : `height: ${height}px`}
		class:zoomed={view !== null}
		data-view-km={view ? `${view[0]},${view[1]}` : null}
		class:dragging={drag !== null}
		on:pointermove={onMove}
		on:pointerleave={() => ((hoverKm = null), (hoverV = null))}
		on:pointerdown={onDown}
		on:pointerup={endPointer}
		on:pointercancel={endPointer}
		on:wheel|nonpassive={onWheel}
		on:dblclick={() => (view = null)}
	></canvas>
	{#if hoverKm != null && hoverCol != null && corridor}
		<div
			class="tip"
			style:left="{tipAt.left}px"
			style:top="{tipAt.top}px"
			bind:offsetWidth={tipW}
			bind:offsetHeight={tipH}
		>
			{#if hoverV != null}
				<div class="cur">
					<span class="k">cursor</span>
					{#if hoverBucket}
						<b>{hoverBucket.lo}–{hoverBucket.hi} km/h</b>
						<span class="k">·</span>
						{pct(hoverBucket.share)} of fixes here <span class="k">·</span>
						{pct(hoverBucket.below)} slower
					{:else}
						<b>{hoverV.toFixed(0)} km/h</b>
					{/if}
					<span class="k"
						>· {corridor.stats.n[hoverCol] > 0
							? `n ${corridor.stats.n[hoverCol].toLocaleString()}`
							: 'no history'}</span
					>
					{#if hoverKmh == null}<span class="k">·</span> {hoverKm.toFixed(2)} km{/if}
				</div>
			{/if}
			{#if hoverKmh != null}
				<div class="drv">
					<span class="k">drive</span>
					<b>{hoverKmh.toFixed(0)} km/h</b>
					{#if hoverTs != null}<span class="k">·</span>
						<b>{new Date(hoverTs).toLocaleTimeString('en-GB')}</b>{/if}
					<span class="k">·</span>
					{hoverKm.toFixed(2)} km
					{#if driveBelow != null}<span class="k">·</span> faster than {pct(driveBelow)}{/if}
				</div>
			{/if}
			{#if hoverV == null}
				<div class="k">
					{#if hoverKmh == null}{hoverKm.toFixed(2)} km ·{/if}
					{corridor.stats.n[hoverCol] > 0
						? `n ${corridor.stats.n[hoverCol].toLocaleString()}`
						: 'no history'}
				</div>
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
	canvas.zoomed {
		cursor: grab;
	}
	canvas.dragging {
		cursor: grabbing;
	}
	canvas {
		display: block;
		touch-action: none;
		width: 100%;
		border-radius: 4px;
		background: var(--km-surface-sunk);
	}
	.tip {
		position: absolute;
		pointer-events: none;
		background: var(--km-glass-tip);
		border: 1px solid var(--km-line-soft);
		border-radius: 4px;
		padding: 4px 8px;
		font-size: 11.5px;
		white-space: nowrap;
	}
	.tip div {
		line-height: 1.3;
	}
	.tip .k {
		color: var(--km-text-faint-3);
	}
	.hint {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		margin: 0;
		color: var(--km-text-faint);
		font-size: 12px;
	}
</style>
