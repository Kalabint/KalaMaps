<!--
  One drive on every page that shows one: the map (framed, with its card), the
  Drives list (that row open), Replay (that window) and Route analysis (that
  drive against its other passes). The page it is on is left out.
-->
<script lang="ts">
	import { page } from '$app/stores';
	import { tripHref } from '$lib/utils/urlState';
	import type { PointRouteStats } from '$lib/stores/pointRoute';

	let { trip }: { trip: Pick<PointRouteStats, 'serverId' | 'deviceId' | 'from' | 'to'> } = $props();

	// Icons as in the nav (tools.ts) and the "Replay the day" link.
	const PAGES = [
		['/map', 'Map', 'map'],
		['/statistics/drives', 'Drives', 'directions_car'],
		['/trip-replay', 'Replay', 'play_circle'],
		['/statistics/route-analysis', 'Route analysis', 'route']
	] as const;
</script>

<div class="trip-links">
	{#each PAGES as [path, label, icon] (path)}
		{#if path !== $page.url.pathname}
			<a href={tripHref(path, trip)}><span class="material-icons">{icon}</span>{label}</a>
		{/if}
	{/each}
</div>

<style>
	/* Equal-width cells that wrap; the button look is TrackRange's presets. */
	.trip-links {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
		gap: 6px;
		margin-bottom: 8px;
	}
	a {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		padding: 5px 6px;
		background: transparent;
		border: 1px solid #737373;
		border-radius: 4px;
		color: #fff;
		font-size: 12px;
		white-space: nowrap;
		text-decoration: none;
	}
	a:hover {
		background: #404040;
	}
	a:focus-visible {
		outline: 2px solid #6ab0ff;
		outline-offset: 1px;
	}
	.material-icons {
		font-size: 16px;
		color: #bbb;
	}
</style>
