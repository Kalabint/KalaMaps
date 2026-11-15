<!--
  The drives of several devices as one list in time order, newest first in day
  groups, each row naming its device. The device lists (DriveList) do the
  loading; this reads their reports (feeds) and pages whichever one holds the
  list back (see driveMerge). What a row does is the page's (onselect).
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import DriveRows from '$lib/components/stats/DriveRows.svelte';
	import type { DriveFeed } from '$lib/components/stats/DriveList.svelte';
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

	let sentinel = $state<HTMLDivElement>();
	let io: IntersectionObserver | null = null;

	function loadNext() {
		const f = merged.next ? feeds[merged.next] : undefined;
		if (f && !f.loading) void f.more();
	}

	$effect(() => {
		if (!sentinel) return;
		const o = new IntersectionObserver((es) => {
			if (es.some((e) => e.isIntersecting)) untrack(loadNext);
		});
		o.observe(sentinel);
		io = o;
		return () => {
			o.disconnect();
			io = null;
		};
	});

	// The observer only fires on a change: after each report, observing again says
	// whether the sentinel is still in view, so a short list keeps filling.
	$effect(() => {
		void feeds;
		if (sentinel && io) {
			io.unobserve(sentinel);
			io.observe(sentinel);
		}
	});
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
				<span class="dev"
					><span class="dot" style:background={by.get(d.device ?? '')?.color}></span>{by.get(
						d.device ?? ''
					)?.name}</span
				>
			{/snippet}
		</DriveRows>
		{#if !rows.length && !merged.next && !loading}<p class="muted">No drives in this range.</p>{/if}
		<div bind:this={sentinel} class="sentinel">
			{#if loading}<span class="spinner"></span>{:else if err}<span class="err">{err}</span>
			{:else if merged.next}
				<button class="more" onclick={loadNext}>Load older drives</button>
			{/if}
		</div>
	</section>
</div>

<style>
	.merged {
		container-type: inline-size;
	}
	.err {
		color: #f87171;
		font-size: 12px;
	}
	.spinner {
		width: 14px;
		height: 14px;
		border: 2px solid #555;
		border-top-color: #3b82f6;
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	.card {
		min-width: 0;
		padding: 12px 14px;
		background: #222;
		border: 1px solid #353535;
		border-radius: 10px;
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
		color: #9e9e9e;
		font-size: 11px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.6px;
	}
	.muted {
		color: #777;
		font-size: 12px;
	}
	.dot {
		display: inline-block;
		width: 8px;
		height: 8px;
		margin-right: 5px;
		border-radius: 50%;
	}
	.sentinel {
		display: flex;
		justify-content: center;
		padding: 10px 0 2px;
		min-height: 20px;
	}
	.more {
		background: #232323;
		border: 1px solid #3a3a3a;
		border-radius: 8px;
		color: #ccc;
		padding: 6px 12px;
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}
</style>
