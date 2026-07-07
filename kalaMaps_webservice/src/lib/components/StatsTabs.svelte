<script lang="ts">
	import { page } from '$app/stores';

	// One entry per statistics tool; the hub grid at /statistics is the same list.
	const tabs = [
		{ href: '/statistics/heatmap', label: 'Heatmap' },
		{ href: '/statistics/travel-time', label: 'Travel time' }
	];
</script>

<nav class="stats-tabs" aria-label="Statistics tools">
	<a class="hub" href="/statistics" title="All statistics tools">
		<span class="material-icons">apps</span>
	</a>
	{#each tabs as t (t.href)}
		<a class="tab" class:active={$page.url.pathname === t.href} href={t.href}>{t.label}</a>
	{/each}
</nav>

<style>
	.stats-tabs {
		display: flex;
		align-items: center;
		gap: 4px;
		height: 36px;
		padding: 3px;
		background-color: #3a3a3a;
		border: 1px solid #444;
		border-radius: 4px;
		box-sizing: border-box;
		overflow-x: auto;
		scrollbar-width: none;
	}

	.hub,
	.tab {
		display: flex;
		align-items: center;
		height: 100%;
		padding: 0 12px;
		border-radius: 3px;
		color: #bbb;
		font-size: 14px;
		text-decoration: none;
		white-space: nowrap;
	}

	.hub {
		padding: 0 6px;
	}

	.hub .material-icons {
		font-size: 18px;
	}

	.hub:hover,
	.tab:hover {
		color: #fff;
		background-color: rgba(255, 255, 255, 0.08);
	}

	.tab.active {
		color: #fff;
		background-color: #3b82f6;
	}
</style>
