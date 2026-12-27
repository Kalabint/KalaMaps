<!--
  One drive on every page that shows one: the map (framed, with its card), the
  Drives list (that row open), Replay (that window) and Route analysis (that
  drive against its other passes). A segmented strip of all four views in a
  fixed order: the page it is on is the active segment (not a link), the others
  link to the same drive. First thing under the trip's title in each container,
  so the strip stays put and only the active segment moves. Look = the app's bar
  (.km-bar in app.css); icons only, with title and aria-label, when the container is
  too narrow for the labels.
-->
<script lang="ts">
	import { page } from '$app/stores';
	import { tripHref } from '$lib/utils/urlState';
	import { statsAccess } from '$lib/stores/statsAccess';
	import type { PointRouteStats } from '$lib/stores/pointRoute';
	import { openPicture } from '$lib/picture/open';
	import { openShare } from '$lib/share/open';

	/** Undefined while the drive is still loading: the strip shows as a shell of the same size. */
	let {
		trip,
		routeAnalysis = true
	}: {
		trip?: Pick<PointRouteStats, 'serverId' | 'deviceId' | 'from' | 'to'>;
		/** False where the window is more than one drive: Route analysis and Picture take one. */
		routeAnalysis?: boolean;
	} = $props();

	// Icons as in the nav (tools.ts) and the "Replay the day" link.
	const PAGES = [
		['/map', 'Map', 'map', 'Open on the map'],
		['/statistics/drives', 'Drives', 'directions_car', 'Open in Drives'],
		['/trip-replay', 'Replay', 'play_circle', 'Replay this drive'],
		['/statistics/route-analysis', 'Route analysis', 'route', 'Route analysis for this drive']
	] as const;
</script>

<div class="trip-row">
	<nav class="trip-links" aria-label="This drive">
		<div class="km-bar" class:sk={!trip}>
			{#each PAGES as [path, label, icon, hint] (path)}
				{#if !trip || path === $page.url.pathname}
					<span
						class:on={trip}
						aria-current={trip ? 'page' : undefined}
						data-view={path}
						title={label}
						aria-label={label}
					>
						<span class="material-icons">{icon}</span><span class="lbl">{label}</span>
					</span>
				{:else if path === '/statistics/route-analysis' && (!routeAnalysis || !$statsAccess)}
					<!-- Without stats access the page redirects to /statistics and the drive is lost. -->
					<span
						class="off"
						data-view={path}
						title={$statsAccess
							? 'Route analysis takes a single drive: pick one drive'
							: 'Route analysis is not available for this account'}
					>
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
	<!-- Beside the strip, not in it: the strip is for views of the drive. -->
	<div class="km-bar pic" class:sk={!trip}>
		<button
			type="button"
			disabled={!trip || !routeAnalysis}
			title={trip && !routeAnalysis
				? 'A picture takes a single drive: pick one drive'
				: 'Make a picture of this drive'}
			onclick={() => trip && openPicture(trip)}
		>
			<span class="material-icons">image</span><span>Picture</span>
		</button>
		<button
			type="button"
			disabled={!trip || !routeAnalysis}
			title={trip && !routeAnalysis
				? 'A link takes a single drive: pick one drive'
				: 'Share a link to this drive'}
			onclick={() =>
				trip &&
				openShare({
					serverId: trip.serverId,
					deviceId: trip.deviceId,
					drive: { from: trip.from, to: trip.to }
				})}
		>
			<span class="material-icons">share</span><span>Share</span>
		</button>
	</div>
</div>

<style>
	/* The container sets --trip-links-bleed to its own side padding, so the bar reaches its edges. */
	.trip-row {
		display: flex;
		margin: 0 calc(-1 * var(--trip-links-bleed, 0px)) 8px;
	}
	.trip-links {
		container-type: inline-size;
		flex: 1;
		min-width: 0;
	}
	/* Icon over a small word: narrow enough to leave the strip its labels on a phone. */
	.pic {
		border-left: 1px solid var(--km-divider);
	}
	.pic > button {
		flex-direction: column;
		gap: 0;
		width: 48px;
		padding: 2px 0;
		font-size: 10px;
		line-height: 1.2;
	}
	.pic > button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.km-bar > span {
		cursor: default;
	}
	.km-bar > span.off {
		opacity: 0.4;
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
