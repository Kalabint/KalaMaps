<!--
  One drive on every page that shows one: the map (framed, with its card), the
  Drives list (that row open), Replay (that window) and Route analysis (that
  drive against its other passes). A segmented strip of all four views in a
  fixed order: the page it is on is the active segment (not a link), the others
  link to the same drive. First thing under the trip's title in each container,
  so the strip stays put and only the active segment moves. Look = the app's
  segmented toggle (.seg, as DriveTimeline / VehiclePanel); icons only, with
  title and aria-label, when the container is too narrow for the labels.
-->
<script lang="ts">
	import { page } from '$app/stores';
	import { tripHref } from '$lib/utils/urlState';
	import type { PointRouteStats } from '$lib/stores/pointRoute';

	let { trip }: { trip: Pick<PointRouteStats, 'serverId' | 'deviceId' | 'from' | 'to'> } = $props();

	// Icons as in the nav (tools.ts) and the "Replay the day" link.
	const PAGES = [
		['/map', 'Map', 'map', 'Open on the map'],
		['/statistics/drives', 'Drives', 'directions_car', 'Open in Drives'],
		['/trip-replay', 'Replay', 'play_circle', 'Replay this drive'],
		['/statistics/route-analysis', 'Route analysis', 'route', 'Route analysis for this drive']
	] as const;
</script>

<nav class="trip-links" aria-label="This drive">
	<div class="seg">
		{#each PAGES as [path, label, icon, hint] (path)}
			{#if path === $page.url.pathname}
				<span class="on" aria-current="page" data-view={path} title={label} aria-label={label}>
					<span class="material-icons">{icon}</span><span class="lbl">{label}</span>
				</span>
			{:else}
				<a href={tripHref(path, trip)} data-view={path} title={hint} aria-label={hint}>
					<span class="material-icons">{icon}</span><span class="lbl">{label}</span>
				</a>
			{/if}
		{/each}
	</div>
</nav>

<style>
	.trip-links {
		container-type: inline-size;
		margin-bottom: 8px;
	}
	.seg {
		display: flex;
		gap: 2px;
		background: #232323;
		border: 1px solid #3a3a3a;
		border-radius: 8px;
		padding: 2px;
	}
	.seg > * {
		flex: 1 1 auto;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 4px;
		color: #9e9e9e;
		font-size: 12px;
		font-weight: 600;
		padding: 6px 6px;
		border-radius: 6px;
		white-space: nowrap;
		text-decoration: none;
	}
	a:hover {
		color: #fff;
	}
	a:focus-visible {
		outline: 2px solid #6ab0ff;
		outline-offset: 1px;
	}
	.seg > .on {
		background: #3b82f6;
		color: #fff;
	}
	.material-icons {
		font-size: 16px;
		color: inherit;
	}
	/* Labels need ~330px; below that the icons carry it (title and aria-label name the page). */
	@container (max-width: 330px) {
		.lbl {
			display: none;
		}
	}
</style>
