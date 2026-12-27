<script module lang="ts">
	import type { PulseWidgetDef } from '../types';

	export const widget: PulseWidgetDef = {
		id: 'trip-ends',
		title: 'Trip ends',
		description: 'How many trips ended at a known place, and the trips between the busiest places.',
		needs: ['routine'],
		defaultOn: true,
		order: 120
	};
</script>

<script lang="ts">
	import '../widgets.css';
	import type { PulseWidgetCtx } from '../types';

	import type { TripEnds } from '$lib/utils/pulseRoutine';
	import { places } from '$lib/stores/places';
	import { placeAt } from '$lib/utils/places';

	/** The node's name, cut to what fits over a circle; else its rank. */
	function label(n: { id: number; lat: number; lon: number }): string {
		const name = placeAt($places, n.lat, n.lon)?.name;
		if (!name) return `#${n.id + 1}`;
		return name.length > 14 ? `${name.slice(0, 13)}…` : name;
	}

	let { ctx }: { ctx: PulseWidgetCtx } = $props();

	const W = 330;
	const H = 200;
	const PAD = 38;
	const STUB = 14;

	/**
	 * Fit the nodes to the box with one scale on both axes, so geometry stays true. When that
	 * leaves two circles touching (a far-off place squeezes the rest together) distances from the
	 * centroid are compressed with a sqrt instead: directions and order are kept, distances are not.
	 */
	function layout(ends: TripEnds) {
		const peak = Math.max(1, ...ends.nodes.map((n) => n.ends));
		const rs = ends.nodes.map((n) => Math.max(4, 12 * Math.sqrt(n.ends / peak)));
		const fit = (pos: { x: number; y: number }[]) => {
			const xs = pos.map((p) => p.x);
			const ys = pos.map((p) => p.y);
			const sx = Math.max(...xs) - Math.min(...xs);
			const sy = Math.max(...ys) - Math.min(...ys);
			const k = Math.min(
				sx > 0 ? (W - 2 * PAD) / sx : Infinity,
				sy > 0 ? (H - 2 * PAD) / sy : Infinity
			);
			const s = Number.isFinite(k) ? k : 1;
			const mx = (Math.max(...xs) + Math.min(...xs)) / 2;
			const my = (Math.max(...ys) + Math.min(...ys)) / 2;
			return pos.map((p) => ({ x: W / 2 + (p.x - mx) * s, y: H / 2 - (p.y - my) * s }));
		};
		const collides = (pt: { x: number; y: number }[]) =>
			pt.some((a, i) =>
				pt.some((b, j) => j > i && Math.hypot(a.x - b.x, a.y - b.y) < rs[i] + rs[j] + 26)
			);
		let pt = fit(ends.nodes);
		if (collides(pt)) {
			pt = fit(
				ends.nodes.map((n) => {
					const d = Math.hypot(n.x, n.y);
					return d > 0 ? { x: (n.x / d) * Math.sqrt(d), y: (n.y / d) * Math.sqrt(d) } : n;
				})
			);
		}
		// Places a few hundred metres apart still touch after the sqrt: push overlapping circles
		// apart along their line, which keeps the neighbours' bearing but not their distance.
		for (let it = 0; it < 60 && collides(pt); it++) {
			for (let i = 0; i < pt.length; i++) {
				for (let j = i + 1; j < pt.length; j++) {
					const dx = pt[j].x - pt[i].x;
					const dy = pt[j].y - pt[i].y;
					const d = Math.hypot(dx, dy) || 0.01;
					const gap = rs[i] + rs[j] + 26 - d;
					if (gap <= 0) continue;
					const ux = dx ? dx / d : 1;
					const uy = dx ? dy / d : 0;
					pt[i] = { x: pt[i].x - (ux * gap) / 2, y: pt[i].y - (uy * gap) / 2 };
					pt[j] = { x: pt[j].x + (ux * gap) / 2, y: pt[j].y + (uy * gap) / 2 };
				}
			}
		}
		// Stubs point away from the middle of the shown nodes.
		const cx = pt.reduce((a, p) => a + p.x, 0) / pt.length;
		const cy = pt.reduce((a, p) => a + p.y, 0) / pt.length;
		const peakE = Math.max(1, ...ends.edges.map((e) => e.n));
		return {
			nodes: ends.nodes.map((n, i) => {
				let dx = pt[i].x - cx;
				let dy = pt[i].y - cy;
				let d = Math.hypot(dx, dy);
				if (d < 1) {
					dx = 0;
					dy = -1;
					d = 1;
				}
				const ux = dx / d;
				const uy = dy / d;
				return {
					...n,
					px: pt[i].x,
					py: pt[i].y,
					r: rs[i],
					sx1: pt[i].x + ux * rs[i],
					sy1: pt[i].y + uy * rs[i],
					sx2: pt[i].x + ux * (rs[i] + STUB),
					sy2: pt[i].y + uy * (rs[i] + STUB),
					lx: pt[i].x + ux * (rs[i] + STUB + 7),
					ly: pt[i].y + uy * (rs[i] + STUB + 7)
				};
			}),
			edges: ends.edges.map((e) => ({
				...e,
				w: peakE > 1 ? 1 + (5 * (e.n - 1)) / (peakE - 1) : 1,
				i: e.a,
				j: e.b
			}))
		};
	}
</script>

{#if ctx.routine}
	{@const rt = ctx.routine}
	<section class="card">
		<div class="card-head">
			<h3>trip ends</h3>
			{#if rt.ends}<span class="muted">{rt.ends.known} known places</span>{/if}
		</div>
		{#if rt.ends}
			<div class="explore-row">
				<b>{rt.ends.endsKnown} / {rt.ends.tripsW}</b>
				<span class="cmp">ended at a known place</span>
			</div>
			<div class="share-bar" role="img" aria-label="Trips that ended at a known place">
				{#if rt.ends.tripsW > 0}
					<i
						style:width="{(rt.ends.endsKnown / rt.ends.tripsW) * 100}%"
						style:background="var(--km-primary)"
					></i>
				{/if}
			</div>
			<div class="chart-key">
				<span
					><i style="background:var(--km-primary)"></i>known place
					<small>{rt.ends.endsKnown}</small></span
				>
				<span
					><i
						style="background:var(--km-surface);border:1px solid var(--km-border);box-sizing:border-box"
					></i>elsewhere
					<small>{rt.ends.tripsW - rt.ends.endsKnown}</small></span
				>
			</div>
			{#if rt.ends.nodes.length}
				{@const g = layout(rt.ends)}
				{@const loops = g.nodes.reduce((a, n) => a + n.loops, 0)}
				<div class="chart-cap">places and the trips between them · #1 is the busiest</div>
				<svg
					class="node-plot"
					viewBox="0 0 {W} {H}"
					role="img"
					aria-label="Places and the trips between them"
				>
					{#each g.edges as e (e.a + '-' + e.b)}
						{@const p = g.nodes[e.a]}
						{@const q = g.nodes[e.b]}
						<line
							x1={p.px}
							y1={p.py}
							x2={q.px}
							y2={q.py}
							stroke="var(--km-primary)"
							stroke-width={e.w}
						/>
					{/each}
					{#each g.nodes as n (n.id)}
						{#if n.elsewhere > 0}
							<line
								x1={n.sx1}
								y1={n.sy1}
								x2={n.sx2}
								y2={n.sy2}
								stroke="var(--km-text-faint-2)"
								stroke-width="1"
							/>
							<text
								x={n.lx}
								y={n.ly}
								class="n-lbl"
								fill="var(--km-text-faint-2)"
								text-anchor="middle"
								dy="3.5">{n.elsewhere}</text
							>
						{/if}
					{/each}
					{#each g.nodes as n (n.id)}
						<circle cx={n.px} cy={n.py} r={n.r} fill="var(--km-primary-strong)" />
					{/each}
					{#each g.edges as e (e.a + '-' + e.b)}
						{@const p = g.nodes[e.a]}
						{@const q = g.nodes[e.b]}
						{@const len = Math.hypot(q.px - p.px, q.py - p.py)}
						{#if len > p.r + q.r + 30 && !g.nodes.some((o) => o.id !== e.a && o.id !== e.b && Math.hypot(o.px - (p.px + q.px) / 2, o.py - (p.py + q.py) / 2) < o.r + 14)}
							<text
								x={(p.px + q.px) / 2 - ((q.py - p.py) / len) * (e.w / 2 + 7)}
								y={(p.py + q.py) / 2 + ((q.px - p.px) / len) * (e.w / 2 + 7)}
								class="n-lbl"
								fill="var(--km-text-muted)"
								text-anchor="middle"
								dy="3.5">{e.n}</text
							>
						{/if}
					{/each}
					{#each g.nodes as n (n.id)}
						<text
							x={n.px}
							y={n.py - n.r - 3}
							class="n-lbl"
							fill="var(--km-text-muted)"
							text-anchor="middle">{label(n)}</text
						>
					{/each}
				</svg>
				<div class="chart-key">
					<span
						><i style="background:var(--km-primary-strong);border-radius:50%"></i>place, sized by
						usual ends</span
					>
					<span><i style="background:var(--km-primary);height:2px"></i>trips between</span>
					<span><i style="background:var(--km-text-faint-2);height:2px"></i>to elsewhere</span>
					{#if loops > 0}<span>same place <small>{loops}</small></span>{/if}
				</div>
			{/if}
		{:else}
			<div class="explore-row">
				<b>—</b><span class="cmp">no usual places yet</span>
			</div>
		{/if}
	</section>
{/if}

<style>
	.share-bar i {
		display: block;
		height: 100%;
	}
	.node-plot {
		display: block;
		width: 100%;
		height: auto;
		margin-top: 4px;
	}
	.n-lbl {
		font-size: 10px;
	}
</style>
