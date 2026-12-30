<!-- The map's route strip: the followed device, live. -->
<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { followDevice } from '$lib/stores/shared';
	import { pointRouteStats } from '$lib/stores/pointRoute';
	import { deviceHref } from '$lib/utils/urlState';
	import { createLiveFeed, sharedFlyBy } from '$lib/utils/liveFollow';
	import { lagSeconds, stripStats } from '$lib/utils/mapRouteStrip';
	import { INSIGHTS_TOOLS } from '$lib/components/insights/tools';
	import RouteStrip from './RouteStrip.svelte';

	// The same engine as Route analysis and Live delta: on the map nothing else feeds
	// it, so this strip starts the feed on mount and stops it on destroy.
	const fly = sharedFlyBy();
	const feed = createLiveFeed(fly, { statsBody: stripStats });
	// Route analysis first, Live delta right of it: the strip's two ways on.
	const tools = ['/statistics/route-analysis', '/statistics/live-delta'].map(
		(href) => INSIGHTS_TOOLS.find((t) => t.href === href)!
	);
	$: links = tools.map((tool) => ({
		name: tool.name,
		icon: tool.icon,
		href: deviceHref(
			tool.href,
			$followDevice ?? '',
			// Live delta has no drive to show: it is live only.
			tool.href === '/statistics/route-analysis' ? $pointRouteStats : null
		)
	}));

	// The lag grows between fixes, so the wall clock is read on its own timer.
	let nowMs = Date.now();
	let stopFeed = () => {};
	let clock: ReturnType<typeof setInterval> | undefined;
	onMount(() => {
		stopFeed = feed.start();
		nowMs = Date.now();
		clock = setInterval(() => (nowMs = Date.now()), 1000);
	});
	onDestroy(() => {
		stopFeed();
		clearInterval(clock);
	});
</script>

{#if $followDevice}
	<RouteStrip fly={$fly} lagS={lagSeconds($fly.trail, nowMs)} {links} on:hide />
{/if}
