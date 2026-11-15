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

	const PAGES = [
		['/map', 'Map'],
		['/statistics/drives', 'Drives'],
		['/trip-replay', 'Replay'],
		['/statistics/route-analysis', 'Route analysis']
	] as const;
</script>

<div class="trip-links">
	{#each PAGES as [path, label] (path)}
		{#if path !== $page.url.pathname}<a href={tripHref(path, trip)}>{label}</a>{/if}
	{/each}
</div>

<style>
	.trip-links {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 14px;
		margin-bottom: 6px;
		font-size: 13px;
	}
	a {
		color: #6ab0ff;
		text-decoration: none;
	}
	a:hover {
		text-decoration: underline;
	}
</style>
