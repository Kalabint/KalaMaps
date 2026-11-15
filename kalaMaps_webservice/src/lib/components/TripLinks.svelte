<!--
  One drive on every page that shows one: the map (framed, with its card), the
  Drives list (that row open), Replay (that window) and Route analysis (that
  drive against its other passes). The page it is on is left out. Icon-only
  links, to slot into the header or line that holds the container's own
  actions (same look as the trip card's .pr-act buttons).
-->
<script lang="ts">
	import { page } from '$app/stores';
	import { tripHref } from '$lib/utils/urlState';
	import type { PointRouteStats } from '$lib/stores/pointRoute';

	let { trip }: { trip: Pick<PointRouteStats, 'serverId' | 'deviceId' | 'from' | 'to'> } = $props();

	// Icons as in the nav (tools.ts) and the "Replay the day" link.
	const PAGES = [
		['/map', 'Open on the map', 'map'],
		['/statistics/drives', 'Open in Drives', 'directions_car'],
		['/trip-replay', 'Replay this drive', 'play_circle'],
		['/statistics/route-analysis', 'Route analysis for this drive', 'route']
	] as const;
</script>

<span class="trip-links">
	{#each PAGES as [path, label, icon] (path)}
		{#if path !== $page.url.pathname}
			<a href={tripHref(path, trip)} title={label} aria-label={label}>
				<span class="material-icons">{icon}</span>
			</a>
		{/if}
	{/each}
</span>

<style>
	.trip-links {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex-shrink: 0;
	}
	a {
		display: flex;
		color: #aaa;
		text-decoration: none;
	}
	a:hover {
		color: #4a90e2;
	}
	a:focus-visible {
		outline: 2px solid #6ab0ff;
		outline-offset: 1px;
	}
	.material-icons {
		font-size: 18px;
		color: inherit;
	}
</style>
