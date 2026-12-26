<!--
  Pulse: km travelled so far (y) by time of day (x). The chosen day in colour
  with a km label at every trip end, the range's other days in grey, and their
  median dashed.
-->
<script lang="ts">
	import {
		cumAt,
		plotWidth,
		fmtKm,
		medianCurve,
		niceStep,
		scaleKm,
		type Curve
	} from '$lib/utils/pulseCurves';

	interface Span {
		startedAt: number;
		endedAt: number;
	}

	let {
		curve,
		others,
		dayStartMs,
		tripEnds = [],
		live = false,
		highlight = null
	}: {
		curve: Curve;
		/** Curves of the other full days in the range. */
		others: Curve[];
		/** Local midnight of the chosen day. */
		dayStartMs: number;
		/** Trip end instants on the chosen day, epoch ms. */
		tripEnds?: number[];
		/** The chosen day is today: the line ends in a beating dot. */
		live?: boolean;
		highlight?: Span | null;
	} = $props();

	const H = 230;
	const ML = 34;
	const MR = 52;
	const MT = 22;
	const MB = 22;

	let W = $state(640);
	let hoverH = $state<number | null>(null);

	const typical = $derived(others.length >= 2 ? medianCurve(others) : []);
	const endKm = $derived(curve.length ? curve[curve.length - 1][1] : 0);
	const endH = $derived(curve.length ? curve[curve.length - 1][0] : 0);
	/** Fitted by scaleKm; taller days are clipped at the top. */
	const yMax = $derived.by(() => {
		const typicalKm = typical.length ? typical[typical.length - 1][1] : 0;
		const m = Math.max(scaleKm(endKm, typicalKm, others), 1) * 1.1;
		const step = niceStep(m);
		return Math.ceil(m / step) * step;
	});
	const clipped = $derived(others.filter((c) => c[c.length - 1][1] > yMax).length);
	const yTicks = $derived.by(() => {
		const step = niceStep(yMax);
		const out: number[] = [];
		for (let v = 0; v <= yMax + 1e-9; v += step) out.push(v);
		return out;
	});

	const PW = $derived(plotWidth(W, ML, MR));
	const px = (h: number) => ML + (h / 24) * PW;
	const py = (km: number) => MT + (1 - km / yMax) * (H - MT - MB);
	const pathOf = (c: Curve) =>
		c.map(([h, km], i) => `${i ? 'L' : 'M'}${px(h).toFixed(1)},${py(km).toFixed(1)}`).join('');
	/** The chosen day's path, built once: the area and the line both draw it. */
	const mePath = $derived(curve.length ? pathOf(curve) : '');

	const labels = $derived.by(() => {
		const out: { x: number; y: number; text: string }[] = [];
		let prevKm = 0;
		let lastX = -Infinity;
		for (const t of tripEnds) {
			const h = (t - dayStartMs) / 3_600_000;
			const km = cumAt(curve, h);
			const x = px(h);
			if (km - prevKm >= 0.05 && x - lastX >= 34 && x < px(endH) - 30) {
				out.push({ x, y: py(km), text: `+${fmtKm(km - prevKm)}` });
				lastX = x;
				prevKm = km;
			}
		}
		return out;
	});

	function onMove(e: PointerEvent) {
		const r = (e.currentTarget as SVGElement).getBoundingClientRect();
		hoverH = Math.min(24, Math.max(0, PW > 0 ? ((e.clientX - r.left - ML) / PW) * 24 : 0));
	}

	const clock = (h: number) => {
		const m = Math.round(h * 60);
		return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
	};
</script>

<div class="pc" bind:clientWidth={W}>
	<div class="cap">
		{#if hoverH !== null}
			<b>{clock(hoverH)}</b>
			{#if !live || hoverH <= endH}<span class="me">{fmtKm(cumAt(curve, hoverH))} km</span>{/if}
			{#if typical.length}<span class="ty">typical {fmtKm(cumAt(typical, hoverH))} km</span>{/if}
		{:else}
			<span class="me">━ this day</span>
			{#if typical.length}<span class="ty">┅ typical ({others.length} days)</span>{/if}
			<span class="ot">─ other days</span>
		{/if}
	</div>
	<svg
		width={W}
		height={H}
		role="img"
		aria-label="Distance by time of day"
		onpointermove={onMove}
		onpointerleave={() => (hoverH = null)}
	>
		<defs>
			<clipPath id="pc-clip">
				<rect x={ML} y={MT - 1} width={PW} height={H - MT - MB + 2} />
			</clipPath>
			<linearGradient id="pc-fill" x1="0" y1="0" x2="0" y2="1">
				<stop offset="0%" stop-color="var(--km-primary)" stop-opacity="0.35" />
				<stop offset="100%" stop-color="var(--km-primary)" stop-opacity="0" />
			</linearGradient>
		</defs>
		{#each yTicks as v (v)}
			<line class="grid" x1={ML} x2={W - MR} y1={py(v)} y2={py(v)} />
			<text class="tick" x={ML - 6} y={py(v) + 3} text-anchor="end">{v}</text>
		{/each}
		{#each [0, 3, 6, 9, 12, 15, 18, 21, 24] as h (h)}
			<line class="grid v" x1={px(h)} x2={px(h)} y1={MT} y2={H - MB} />
			{#if h % 6 === 0}
				<text class="tick" x={px(h)} y={H - 6} text-anchor="middle"
					>{String(h).padStart(2, '0')}</text
				>
			{/if}
		{/each}
		<text class="tick" x={ML - 6} y={MT - 10} text-anchor="end">km</text>
		{#if clipped}
			<text class="tick" x={W - MR} y={MT - 10} text-anchor="end"
				>{clipped} {clipped === 1 ? 'day' : 'days'} above the scale</text
			>
		{/if}

		{#if highlight}
			{@const a = px(Math.max(0, (highlight.startedAt - dayStartMs) / 3_600_000))}
			{@const b = px(Math.min(24, (highlight.endedAt - dayStartMs) / 3_600_000))}
			<rect class="hl" x={a} y={MT} width={Math.max(2, b - a)} height={H - MT - MB} />
		{/if}

		<g clip-path="url(#pc-clip)">
			{#each others as c, i (i)}
				<path class="other" d={pathOf(c)} />
			{/each}
			{#if typical.length}
				<path class="typical" d={pathOf(typical)} />
			{/if}
		</g>
		{#if curve.length}
			<path
				class="area"
				d={`${mePath}L${px(endH)},${py(0)}L${px(0)},${py(0)}Z`}
				fill="url(#pc-fill)"
			/>
			<path class="me" d={mePath} />
			{#each labels as l (l.x)}
				<circle class="tick-dot" cx={l.x} cy={l.y} r="2.5" />
				<text class="trip" x={l.x} y={l.y - 7} text-anchor="middle">{l.text}</text>
			{/each}
			<circle class="end" cx={px(endH)} cy={py(endKm)} r="4" />
			{#if live}
				<circle class="beat" cx={px(endH)} cy={py(endKm)} r="4" />
			{/if}
			<text class="total" x={px(endH) + 8} y={py(endKm) + 4}>{fmtKm(endKm)}</text>
		{/if}

		{#if hoverH !== null}
			<line class="cursor" x1={px(hoverH)} x2={px(hoverH)} y1={MT} y2={H - MB} />
			{#if typical.length}
				<circle class="ty-dot" cx={px(hoverH)} cy={py(cumAt(typical, hoverH))} r="3" />
			{/if}
			{#if !live || hoverH <= endH}
				<circle class="end" cx={px(hoverH)} cy={py(cumAt(curve, hoverH))} r="3.5" />
			{/if}
		{/if}
	</svg>
</div>

<style>
	.pc {
		width: 100%;
		user-select: none;
	}
	.cap {
		display: flex;
		gap: 12px;
		min-height: 18px;
		font-size: 11.5px;
		color: var(--km-text-muted);
		font-variant-numeric: tabular-nums;
	}
	.cap b {
		color: var(--km-text-strong);
	}
	.cap .me {
		color: var(--km-blue-sky);
	}
	.cap .ty {
		color: var(--km-text-cool);
	}
	.cap .ot {
		color: var(--km-text-cool-faint);
	}
	svg {
		display: block;
		touch-action: pan-y;
	}
	.grid {
		stroke: var(--km-bg);
		stroke-width: 1;
	}
	.grid.v {
		stroke: var(--km-surface);
	}
	.tick {
		fill: var(--km-text-faint);
		font-size: 10px;
		font-variant-numeric: tabular-nums;
	}
	.hl {
		fill: var(--km-primary);
		opacity: 0.12;
	}
	.other {
		fill: none;
		stroke: var(--km-text-cool-faint);
		stroke-width: 1;
		opacity: 0.45;
	}
	.typical {
		fill: none;
		stroke: var(--km-text-cool);
		stroke-width: 1.5;
		stroke-dasharray: 5 4;
	}
	path.me {
		fill: none;
		stroke: var(--km-primary);
		stroke-width: 2.5;
		stroke-linejoin: round;
	}
	.end,
	.tick-dot {
		fill: var(--km-primary);
		stroke: var(--km-surface-sunk);
		stroke-width: 1.5;
	}
	.ty-dot {
		fill: var(--km-text-cool);
	}
	.beat {
		fill: none;
		stroke: var(--km-primary);
		stroke-width: 2;
		transform-box: fill-box;
		transform-origin: center;
		animation: beat 1.4s ease-out infinite;
	}
	@keyframes beat {
		0% {
			transform: scale(1);
			opacity: 0.9;
		}
		100% {
			transform: scale(3.2);
			opacity: 0;
		}
	}
	.trip,
	.total {
		paint-order: stroke;
		stroke: var(--km-surface-blue);
		stroke-width: 3px;
		stroke-linejoin: round;
	}
	.trip {
		fill: var(--km-blue-baby);
		font-size: 10px;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.total {
		fill: var(--km-text-strong);
		font-size: 13px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.cursor {
		stroke: var(--km-text-cool-dim);
		stroke-width: 1;
		stroke-dasharray: 2 3;
	}
</style>
