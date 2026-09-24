<script lang="ts">
	import '$lib/styles/nav-rail.css';
	import type { Snippet } from 'svelte';
	import { STATS_TOOLS } from './tools';

	let { current, children }: { current: string; children?: Snippet } = $props();
</script>

<div class="sb-head">
	<a class="ibtn" href="/map" title="Back to map"><span class="material-icons">map</span></a>
	<span class="title">Statistics</span>
</div>
<nav class="sb-list tools">
	{#each STATS_TOOLS as t (t.href)}
		<a class="nav-item" class:active={t.href === current} href={t.href} title={t.desc}>
			<span class="material-icons">{t.icon}</span>
			<span class="label">{t.name}</span>
		</a>
	{/each}
</nav>
{#if children}
	<div class="rail-extra">{@render children()}</div>
{/if}

<style>
	.tools {
		flex: 0 0 auto;
		border-bottom: 1px solid #374151;
	}
	.rail-extra {
		padding: 10px;
	}
</style>
