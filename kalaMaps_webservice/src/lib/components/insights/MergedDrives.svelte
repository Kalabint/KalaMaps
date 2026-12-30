<!--
  The drives of several devices as one list in time order, newest first in day
  groups, each row naming its device. The device lists (DriveList) do the
  loading; this reads their reports (feeds) and pages whichever one holds the
  list back (see driveMerge). What a row does is the page's (onselect).
-->
<script lang="ts">
	import DriveRows from '$lib/components/insights/DriveRows.svelte';
	import LoadSentinel from '$lib/components/insights/LoadSentinel.svelte';
	import DeviceTag from '$lib/components/insights/DeviceTag.svelte';
	import type { DriveFeed } from '$lib/components/insights/DriveList.svelte';
	import { mergeDrives, type MergedDrive } from '$lib/utils/driveMerge';
	import type { DriveMarks } from '$lib/utils/driveMarks';
	import { fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';

	let {
		devices,
		feeds,
		isOpen,
		onselect,
		marks
	}: {
		devices: { key: string; name: string; color: string }[];
		feeds: Record<string, DriveFeed | undefined>;
		isOpen: (d: MergedDrive) => boolean;
		onselect: (d: MergedDrive) => void;
		marks?: DriveMarks<MergedDrive>;
	} = $props();

	const merged = $derived(
		mergeDrives(
			devices.map((v) => {
				const f = feeds[v.key];
				return { key: v.key, drives: f?.drives ?? [], done: !!f && (f.done || !!f.err) };
			})
		)
	);
	const rows = $derived(merged.rows);
	const loading = $derived(devices.some((v) => feeds[v.key]?.loading));
	const err = $derived(devices.map((v) => feeds[v.key]?.err).find((e) => e) ?? null);
	const totalM = $derived(rows.reduce((a, d) => a + d.distanceM, 0));
	const totalS = $derived(rows.reduce((a, d) => a + d.durationS, 0));
	const by = $derived(new Map(devices.map((v) => [v.key, v])));

	function loadNext() {
		const f = merged.next ? feeds[merged.next] : undefined;
		if (f && !f.loading) void f.more();
	}
</script>

<div class="merged">
	<section class="card">
		<div class="card-head">
			<h3>drives · by time</h3>
			<span class="muted">
				{rows.length}{merged.next ? '+' : ''}
				{rows.length === 1 ? 'drive' : 'drives'} · {fmtDistance(totalM)} · {fmtDuration(totalS)}
				{#if merged.next}· loaded so far{/if}
			</span>
		</div>
		<DriveRows drives={rows} {isOpen} {onselect} {marks}>
			{#snippet tag(d)}
				<DeviceTag name={by.get(d.device ?? '')?.name} color={by.get(d.device ?? '')?.color} />
			{/snippet}
		</DriveRows>
		{#if !rows.length && !merged.next && !loading}<p class="muted">No drives in this range.</p>{/if}
		<LoadSentinel
			load={loadNext}
			allowed={!loading && !!merged.next}
			{loading}
			{err}
			label={merged.next ? 'Load older drives' : null}
		/>
	</section>
</div>

<style>
	.merged {
		container-type: inline-size;
	}
	.card {
		min-width: 0;
	}
	.card-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		margin-bottom: 8px;
	}
	h3 {
		margin: 0;
		color: var(--km-text-muted);
		font-size: 11px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.6px;
	}
	.muted {
		color: var(--km-text-faint-2);
		font-size: 12px;
	}
</style>
