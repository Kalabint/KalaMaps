<script lang="ts">
	import '$lib/styles/nav-rail.css';
	import type { Snippet } from 'svelte';
	import { STATS_TOOLS } from './tools';

	let {
		current,
		mini = false,
		onToggle = undefined,
		children
	}: {
		current: string;
		/** Icons only; the head keeps just the expand button. */
		mini?: boolean;
		onToggle?: () => void;
		children?: Snippet;
	} = $props();
</script>

<div class="sb-head">
	{#if !mini}
		<a class="ibtn" href="/map" title="Back to map"><span class="material-icons">map</span></a>
		<span class="title">Statistics</span>
	{/if}
	{#if onToggle}
		<button
			class="ibtn"
			title={mini ? 'Show the menu' : 'Hide the menu'}
			aria-label={mini ? 'Show the menu' : 'Hide the menu'}
			onclick={onToggle}
		>
			<span class="material-icons">{mini ? 'chevron_right' : 'chevron_left'}</span>
		</button>
	{/if}
</div>
<nav class="sb-list tools" class:mini>
	{#each STATS_TOOLS as t (t.href)}
		<a class="nav-item" class:active={t.href === current} href={t.href} title={t.desc}>
			<span class="material-icons">{t.icon}</span>
			{#if !mini}<span class="label">{t.name}</span>{/if}
		</a>
	{/each}
</nav>
{#if children && !mini}
	<div class="rail-extra">{@render children()}</div>
{/if}

<style>
	.tools {
		flex: 0 0 auto;
		border-bottom: 1px solid #374151;
	}
	.tools.mini {
		padding: 8px 6px;
	}
	.rail-extra {
		padding: 10px;
	}
</style>
