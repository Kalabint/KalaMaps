<script lang="ts">
	import '$lib/styles/nav-rail.css';
	import { STATS_TOOLS } from './tools';

	let {
		current,
		mini = false,
		onToggle = undefined
	}: {
		current: string;
		/** Icons only; the head keeps just the expand button. */
		mini?: boolean;
		onToggle?: () => void;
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
			<!-- menu / menu_open: the navigation drawer's icon; chevrons belong to the panel handle. -->
			<span class="material-icons">{mini ? 'menu' : 'menu_open'}</span>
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

<style>
	.tools {
		flex: 0 0 auto;
		border-bottom: 1px solid #374151;
	}
	.tools.mini {
		padding: 8px 6px;
	}
</style>
