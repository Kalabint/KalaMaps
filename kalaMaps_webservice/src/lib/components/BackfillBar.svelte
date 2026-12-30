<script lang="ts">
	// One back→front backfill bar: the track is [earliest, now]; the loaded fill
	// is the loader's delivery front, the pruned fill (a subset) is the pruner's
	// historical front. Pruned ≤ loaded ≤ full by construction. Under it one line in
	// two halves, the loader's and the pruner's share and count.
	import type { pointsLabel } from '$lib/utils/pointCount';
	import { fullDate } from '$lib/utils/dateLabels';

	export let loadedFrac = 0;
	export let prunedFrac = 0;
	export let loaderDone = false;
	export let prunerDone = false;
	export let hasData = true;
	export let earliest: string | null = null;
	export let loadedTo: string | null = null;
	export let prunedTo: string | null = null;
	/** Stored positions; null while unknown. */
	export let counts: ReturnType<typeof pointsLabel> = null;

	const pct = (f: number) => `${Math.round(f * 100)}%`;
	const day = (s: string | null) => (s ? fullDate(s.slice(0, 10)) : '?');

	// the icons of the System page's Loader and Pruner stations
	$: halves = [
		{
			name: 'Loader',
			icon: 'download',
			kind: 'loaded',
			frac: loadedFrac,
			done: loaderDone,
			count: counts?.raw
		},
		{
			name: 'Pruner',
			icon: 'content_cut',
			kind: 'pruned',
			frac: prunedFrac,
			done: prunerDone,
			count: counts?.kept
		}
	];
</script>

<div
	class="bf"
	class:empty={!hasData}
	title={hasData
		? `loaded ${day(earliest)} → ${loaderDone ? 'now' : day(loadedTo)} (${pct(loadedFrac)}) · pruned → ${day(prunedTo)} (${pct(prunedFrac)})`
		: 'No data loaded yet'}
>
	<div class="bf-track">
		{#if hasData}
			<div class="bf-loaded" class:done={loaderDone} style={`width:${pct(loadedFrac)}`}></div>
			<div class="bf-pruned" class:done={prunerDone} style={`width:${pct(prunedFrac)}`}></div>
		{/if}
	</div>
	<div class="bf-line" title={counts?.title}>
		{#each halves as h (h.name)}
			<span class="bf-half" role="group" aria-label={h.name}>
				<span class={`material-icons bf-num ${h.kind}`} class:done={h.done} aria-hidden="true"
					>{h.icon}</span
				>
				<span class={`bf-num ${h.kind}`} class:done={h.done}>{hasData ? pct(h.frac) : '—'}</span>
				<span class="bf-count">{h.count ?? ''}</span>
			</span>
		{/each}
	</div>
</div>

<style>
	.bf {
		min-width: 12.5rem;
		text-align: left;
	}
	.bf-track {
		position: relative;
		height: 8px;
		border-radius: 4px;
		background: var(--km-tint-10);
		overflow: hidden;
	}
	/* loaded but not yet pruned (lighter) */
	.bf-loaded {
		position: absolute;
		inset: 0 auto 0 0;
		background: var(--km-accent-55);
		opacity: 0.55;
	}
	.bf-loaded.done {
		opacity: 0.4;
	}
	/* pruned (the durable archive front) — drawn over loaded, from the left */
	.bf-pruned {
		position: absolute;
		inset: 0 auto 0 0;
		background: var(--km-ok-dot);
	}
	.bf-pruned.done {
		background: var(--km-ok-deep);
	}
	.bf-line {
		display: grid;
		grid-template-columns: 1fr 1fr;
		column-gap: 12px;
		margin-top: 6px;
		font-size: 12px;
		line-height: 16px;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	/* fixed columns: every icon, share and count has the same left edge in all rows */
	.bf-half {
		display: grid;
		grid-template-columns: 13px 31px auto;
		column-gap: 5px;
		align-items: center;
		justify-content: start;
		height: 16px;
	}
	.bf-half .material-icons {
		font-size: 13px;
	}
	.bf-count {
		color: var(--km-text-muted);
	}
	/* each share in the colour of its fill */
	.bf-num.loaded {
		color: var(--km-accent);
	}
	.bf-num.pruned {
		color: var(--km-ok-dot);
	}
	.bf-num.pruned.done {
		color: var(--km-ok-deep);
	}
	.bf.empty .bf-num {
		color: var(--km-text-muted);
		opacity: 0.5;
	}
	.bf.empty .bf-track {
		opacity: 0.4;
	}
</style>
