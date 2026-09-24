<script lang="ts">
	import type { Snippet } from 'svelte';
	import { STATS_TOOLS } from './tools';

	let { current, children }: { current: string; children?: Snippet } = $props();
</script>

<div class="rail-head">
	<a class="back" href="/map" title="Back to the map" aria-label="Back to the map">
		<span class="material-icons">arrow_back</span>
	</a>
	<span>Statistics</span>
</div>
<nav class="tools">
	{#each STATS_TOOLS as t (t.href)}
		<a class="tool" class:active={t.href === current} href={t.href} title={t.desc}>
			<span class="material-icons">{t.icon}</span>
			<span>{t.name}</span>
		</a>
	{/each}
</nav>
{#if children}
	<div class="rail-extra">{@render children()}</div>
{/if}

<style>
	.rail-head {
		display: flex;
		align-items: center;
		gap: 12px;
		height: 56px;
		padding: 0 16px;
		font-size: 17px;
		font-weight: 600;
		border-bottom: 1px solid #2a2a2a;
	}
	.back {
		display: flex;
		color: #eee;
	}
	.tools {
		display: flex;
		flex-direction: column;
		padding: 6px 0;
		border-bottom: 1px solid #2a2a2a;
	}
	.tool {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 11px 18px;
		color: #ddd;
		text-decoration: none;
		font-size: 14px;
	}
	.tool:hover {
		background: #1f1f24;
	}
	.tool.active {
		background: #25252d;
		color: #fff;
	}
	.tool .material-icons {
		font-size: 20px;
	}
	.rail-extra {
		padding: 10px;
	}
</style>
