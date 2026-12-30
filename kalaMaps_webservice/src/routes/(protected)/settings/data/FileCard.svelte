<!--
  One track file: name, what it is, whose it is, and its way to the map in three stations.
  What the check found and what can be done with it follow as children.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import FlowRail from '$lib/components/FlowRail.svelte';
	import { lineInto, STATIONS, type Way } from '$lib/utils/trackImport/card';

	let {
		name,
		meta,
		download = null,
		way,
		sub,
		children
	}: {
		name: string;
		meta: string;
		download?: string | null;
		way: Way;
		sub: Snippet;
		children?: Snippet;
	} = $props();

	const stateOf = (i: number) => (i < way.at ? 'done' : i > way.at ? 'next' : way.state);
</script>

<li class="fc">
	<div class="fc-head" class:has-get={download}>
		<strong>{name}</strong>
		<span class="fc-meta">{meta}</span>
		{#if download}
			<a class="fc-get" href={download} download aria-label="Download {name}" title="Download"
				><span class="material-icons">download</span></a
			>
		{/if}
	</div>
	<div class="fc-sub">{@render sub()}</div>
	<div role="status">
		<ol class="fc-way">
			{#each STATIONS as s, i (s.label)}
				{@const state = stateOf(i)}
				{@const into = lineInto(way, i)}
				{@const out = lineInto(way, i + 1)}
				<li class={state}>
					<FlowRail
						icon={s.icon}
						into={i === 0 ? 'none' : into.pipe}
						out={i === STATIONS.length - 1 ? 'none' : out.pipe}
						flowingIn={into.flowing}
						flowingOut={out.flowing}
						busy={state === 'run'}
						idle={state === 'next'}
					/>
					<span class="fc-label">{s.label}</span>
					{#if i === way.at && way.note}
						<span class="fc-note">{way.note}</span>
					{:else if state !== 'run'}
						<span class="fc-said">{state === 'done' ? 'done' : 'not yet'}</span>
					{/if}
				</li>
			{/each}
		</ol>
	</div>
	{@render children?.()}
</li>

<style>
	.fc {
		--ok: var(--km-cta);
		--warn: var(--km-warn-pipe);
		--mark: 26px;
		padding: 0.75rem 0.875rem 0.875rem;
		background: linear-gradient(180deg, var(--km-card-top) -60%, var(--km-surface) 55%);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-md);
		box-shadow:
			0 1px 2px var(--km-card-shadow),
			0 4px 14px var(--km-card-shadow-wide);
		line-height: 1.45;
		overflow-wrap: anywhere;
	}
	.fc-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: 0.75rem;
		position: relative;
	}
	/* room for the download button, which stays at the right of the first line */
	.fc-head.has-get {
		padding-right: 36px;
	}
	.fc-head strong {
		flex: 1 1 10rem;
		min-width: 0;
		font-size: 0.9375rem;
		color: var(--km-text-strong);
	}
	.fc-meta,
	.fc-sub {
		color: var(--km-text-muted);
		font-size: 0.75rem;
	}
	.fc-get {
		position: absolute;
		top: -11px;
		right: -10px;
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		color: var(--km-text-muted);
	}
	.fc-get:hover {
		background: var(--km-tint-10);
		color: var(--km-text-strong);
	}
	.fc-get .material-icons {
		font-size: 20px;
	}
	.fc-way {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		margin: 0.875rem 0 0;
		padding: 0;
		list-style: none;
		text-align: center;
	}
	.fc-way li {
		--c: var(--ok);
		display: flex;
		flex-direction: column;
		align-items: center;
	}
	.fc-way li.failed {
		--c: var(--warn);
	}
	.fc-label {
		margin-top: 0.5rem;
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	.next .fc-label {
		font-weight: 400;
		color: var(--km-text-muted);
	}
	.fc-note {
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		color: var(--km-text-muted);
	}
	.run .fc-note {
		color: var(--km-ok-text);
	}
	.failed .fc-note {
		color: var(--km-warn-text);
	}
	.fc-said {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
</style>
