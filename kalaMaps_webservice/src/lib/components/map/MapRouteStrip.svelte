<!-- The map's route strip: the followed device, live. -->
<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { followDevice, followPoint, LiveData } from '$lib/stores/shared';
	import { followedLive } from '$lib/stores/deviceInfo';
	import { pointRouteStats } from '$lib/stores/pointRoute';
	import { deviceHref } from '$lib/utils/urlState';
	import { createLiveFeed, sharedFlyBy } from '$lib/utils/liveFollow';
	import { lagSeconds, stripAt, stripStats } from '$lib/utils/mapRouteStrip';
	import { INSIGHTS_TOOLS } from '$lib/components/insights/tools';
	import RouteStrip from './RouteStrip.svelte';

	// The same engine as Route analysis and Live delta: on the map nothing else feeds
	// it, so this strip starts the feed on mount and stops it on destroy.
	const fly = sharedFlyBy();
	const feed = createLiveFeed(fly, { statsBody: stripStats });
	// Route analysis first, Live delta right of it: the strip's two ways on.
	const tools = ['/insights/route-analysis', '/insights/live-delta'].map(
		(href) => INSIGHTS_TOOLS.find((t) => t.href === href)!
	);
	$: links = tools.map((tool) => ({
		name: tool.name,
		icon: tool.icon,
		href: deviceHref(
			tool.href,
			$followDevice ?? '',
			// Live delta has no drive to show: it is live only.
			tool.href === '/insights/route-analysis' ? $pointRouteStats : null
		)
	}));

	// Where the followed vehicle is drawn. In steps, so the strip is drawn ten times
	// a second and not with every frame.
	$: at =
		$followPoint && $followPoint.key === $followDevice
			? Math.floor($followPoint.ts / 100) * 100
			: null;
	$: shown = at === null ? $fly : stripAt($fly, at);

	// A silent device: the time of the place it stands at.
	$: held = $followDevice ? $LiveData.positions?.[$followDevice] : undefined;
	$: silentSince = held?.fixTime && !$followedLive ? Date.parse(held.fixTime) : null;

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
	<RouteStrip fly={shown} lagS={lagSeconds($fly.trail, nowMs)} {silentSince} {links} on:hide />
{/if}
