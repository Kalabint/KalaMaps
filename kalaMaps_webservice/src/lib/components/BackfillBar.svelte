<script lang="ts">
	// One back→front backfill bar: the track is [earliest, now]; the loaded fill
	// is the loader's delivery front, the pruned fill (a subset) is the pruner's
	// historical front. Pruned ≤ loaded ≤ full by construction.
	export let loadedFrac = 0;
	export let prunedFrac = 0;
	export let loaderDone = false;
	export let prunerDone = false;
	export let hasData = true;
	export let earliest: string | null = null;
	export let loadedTo: string | null = null;
	export let prunedTo: string | null = null;
	export let label = ''; // optional caption (e.g. device name) for the aggregate use

	const pct = (f: number) => `${Math.round(f * 100)}%`;
	const day = (s: string | null) => (s ? s.slice(0, 10) : '?');
</script>

{#if !hasData}
	<div class="bf empty" title="No data loaded yet">
		{#if label}<span class="bf-label">{label}</span>{/if}
		<div class="bf-track"></div>
		<span class="bf-pct dim">—</span>
	</div>
{:else}
	<div
		class="bf"
		title={`loaded ${day(earliest)} → ${loaderDone ? 'now' : day(loadedTo)} (${pct(loadedFrac)}) · on the map → ${day(prunedTo)} (${pct(prunedFrac)})`}
	>
		{#if label}<span class="bf-label">{label}</span>{/if}
		<div class="bf-track">
			<div class="bf-loaded" class:done={loaderDone} style={`width:${pct(loadedFrac)}`}></div>
			<div class="bf-pruned" class:done={prunerDone} style={`width:${pct(prunedFrac)}`}></div>
		</div>
		<span class="bf-pct">
			<span class="bf-num loaded" class:done={loaderDone}>{pct(loadedFrac)}</span>
			<span class="bf-sep">/</span>
			<span class="bf-num pruned" class:done={prunerDone}>{pct(prunedFrac)}</span>
		</span>
	</div>
{/if}

<style>
	.bf {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-width: 9rem;
	}
	.bf-label {
		flex: 0 0 auto;
		font-size: 0.8rem;
		color: var(--km-text, #ddd);
		min-width: 7rem;
	}
	.bf-track {
		position: relative;
		flex: 1 1 auto;
		height: 8px;
		border-radius: 4px;
		background: rgba(255, 255, 255, 0.08);
		overflow: hidden;
	}
	/* loaded but not yet pruned (lighter) */
	.bf-loaded {
		position: absolute;
		inset: 0 auto 0 0;
		background: #3a6ea5;
		opacity: 0.55;
	}
	.bf-loaded.done {
		opacity: 0.4;
	}
	/* pruned (the durable archive front) — drawn over loaded, from the left */
	.bf-pruned {
		position: absolute;
		inset: 0 auto 0 0;
		background: #4cc46a;
	}
	.bf-pruned.done {
		background: #2fa84f;
	}
	/* two fronts: loaded (blue) / pruned (green), tied to the fill colours so the
	   number is unambiguous — a freshly loaded device reads "100% / 0%", not "0%" */
	.bf-pct {
		flex: 0 0 auto;
		font-size: 0.75rem;
		min-width: 4.6rem;
		text-align: right;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.bf-num.loaded {
		color: #6b9fd4;
	}
	.bf-num.pruned {
		color: #4cc46a;
	}
	.bf-num.pruned.done {
		color: #2fa84f;
	}
	.bf-sep {
		color: var(--km-text-dim, #9aa);
		opacity: 0.5;
		margin: 0 0.15rem;
	}
	.dim {
		opacity: 0.5;
	}
	.bf.empty .bf-track {
		opacity: 0.4;
	}
</style>
