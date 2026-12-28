<!-- Replay's route strip: the drive at the playhead. -->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { TrackPoint } from '$lib/utils/follow/trackLod';
	import type { StripLink } from '$lib/utils/mapRouteStrip';
	import { createReplayStats, driveFixes, stripAt } from '$lib/utils/replayStrip';
	import RouteStrip from './RouteStrip.svelte';

	/** The drive's fixes; a stable array, its statistics are kept while it is the same. */
	export let positions: TrackPoint[];
	export let ts: number;
	/** The speed at `ts` as the gauge shows it, where the page has it. */
	export let kmh: number | undefined = undefined;
	export let links: StripLink[] = [];

	const stats = createReplayStats();
	onDestroy(stats.destroy);

	$: fixes = driveFixes(positions);
	$: at = stripAt(fixes, ts, kmh);
	$: if (at) stats.want(fixes, at.positionKm, ts);
</script>

{#if at}
	<RouteStrip fly={{ ...at, ...$stats }} {links} on:hide />
{/if}
