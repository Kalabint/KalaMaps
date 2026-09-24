<!--
  The statistics layout (Traccar-Reports style), placed inside a MapShell: a
  filter bar over the map, a rail left of it with the tool list and the page's
  own extras (desktop), the bottom menu and, on a phone, the tool sheet. The
  map insets it needs come back through the bindable props.
-->
<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import StatsMenuSheet from './StatsMenuSheet.svelte';
	import StatsRail from './StatsRail.svelte';

	const RAIL_W = 280;
	const RAIL_MINI_W = 56;
	const MINI_KEY = 'km_stats_rail_mini';
	/** BottomMenu's height on a phone, where it floats over the map. */
	const MOBILE_MENU_H = 56;

	let {
		current,
		filters,
		summary = undefined,
		filtersOpen = $bindable(true),
		rail = undefined,
		mobileRail = true,
		moreButton = true,
		moreOpen = $bindable(false),
		menuOpen = $bindable(false),
		isMobile = $bindable(false),
		insetTop = $bindable(0),
		insetLeft = $bindable(0),
		insetBottom = $bindable(0)
	}: {
		/** The open tool's href (STATS_TOOLS). */
		current: string;
		filters: Snippet;
		/** Phone: one line standing in for the filter bar while filtersOpen is false. */
		summary?: Snippet;
		filtersOpen?: boolean;
		/** Under the tool list on desktop; behind the filter bar's toggle on a phone. */
		rail?: Snippet;
		/** False when the page shows its rail content elsewhere on a phone. */
		mobileRail?: boolean;
		/** Phone or collapsed rail: the tune button that opens the rail extras under the bar; false when the page opens them itself (moreOpen). */
		moreButton?: boolean;
		moreOpen?: boolean;
		menuOpen?: boolean;
		isMobile?: boolean;
		insetTop?: number;
		insetLeft?: number;
		insetBottom?: number;
	} = $props();

	let filtersH = $state(0);
	let mini = $state(false);
	let railW = $derived(isMobile ? 0 : mini ? RAIL_MINI_W : RAIL_W);

	function toggleMini() {
		mini = !mini;
		localStorage.setItem(MINI_KEY, mini ? '1' : '0');
	}
	let showMore = $derived((isMobile || mini) && mobileRail && rail !== undefined);

	$effect(() => {
		insetTop = filtersH;
		insetLeft = railW;
		insetBottom = isMobile ? MOBILE_MENU_H : 0;
	});

	onMount(() => {
		mini = localStorage.getItem(MINI_KEY) === '1';
		const mq = window.matchMedia('(max-width: 1023px)');
		const update = () => (isMobile = mq.matches);
		update();
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	});
</script>

<div class="sf-filters" style:left="{railW}px" bind:clientHeight={filtersH}>
	{#if isMobile && summary && !filtersOpen}
		<button class="sf-summary" title="Change the selection" onclick={() => (filtersOpen = true)}>
			<span class="sf-summary-text">{@render summary()}</span>
			<span class="material-icons">edit</span>
		</button>
	{:else}
		<div class="sf-bar">
			{@render filters()}
			{#if showMore && moreButton}
				<button
					class="sf-more"
					class:active={moreOpen}
					title={moreOpen ? 'Hide options' : 'More options'}
					aria-label={moreOpen ? 'Hide options' : 'More options'}
					onclick={() => (moreOpen = !moreOpen)}
				>
					<span class="material-icons">tune</span>
				</button>
			{/if}
		</div>
	{/if}
	{#if showMore && moreOpen}
		<div class="sf-more-body km-scroll" style:max-width={isMobile ? undefined : `${RAIL_W}px`}>
			{@render rail?.()}
		</div>
	{/if}
</div>

{#if isMobile}
	<BottomMenu />
	{#if menuOpen}
		<StatsMenuSheet {current} on:close={() => (menuOpen = false)} />
	{/if}
{:else}
	<div class="sf-rail" style:width="{railW}px">
		<div class="sf-rail-body km-scroll">
			<StatsRail {current} {mini} onToggle={toggleMini}>
				{#if rail}{@render rail()}{/if}
			</StatsRail>
		</div>
		{#if !mini}<BottomMenu anchored />{/if}
	</div>
{/if}

<style>
	.sf-filters {
		position: absolute;
		top: 0;
		right: 0;
		z-index: 1000;
		background: #1e1e1e;
		border-bottom: 1px solid #374151;
		color: #eee;
	}
	.sf-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 10px 14px;
		padding: 10px 14px;
	}
	.sf-summary {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		padding: 10px 14px;
		background: none;
		border: none;
		color: #eee;
		font-size: 14px;
		text-align: left;
		cursor: pointer;
	}
	.sf-summary-text {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.sf-summary .material-icons {
		font-size: 18px;
		color: #aaa;
	}
	.sf-more {
		margin-left: auto;
		display: flex;
		padding: 6px;
		background: #2a2a2a;
		color: #ccc;
		border: 1px solid #444;
		border-radius: 4px;
		cursor: pointer;
	}
	.sf-more.active {
		background: #4a90e2;
		border-color: #4a90e2;
		color: #fff;
	}
	.sf-more-body {
		max-height: 45vh;
		overflow-y: auto;
		padding: 4px 14px 12px;
		border-top: 1px solid #2a2a2a;
	}
	.sf-rail {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 0;
		z-index: 1000;
		display: flex;
		flex-direction: column;
		background: #1e1e1e;
		border-right: 1px solid #374151;
		color: #eee;
	}
	.sf-rail-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
	}

	/* Filter bar fields, shared by every statistics page. */
	.sf-bar :global(.seg) {
		display: flex;
		gap: 4px;
	}
	.sf-bar :global(.fld) {
		display: flex;
		flex-direction: column;
		gap: 2px;
		font-size: 11px;
		color: #999;
	}
	.sf-bar :global(.fld select) {
		min-width: 190px;
		padding: 6px 8px;
		background: #2a2a2a;
		color: #eee;
		border: 1px solid #444;
		border-radius: 4px;
		font-size: 13px;
	}
	.sf-bar :global(.fld input[type='range']) {
		min-width: 160px;
		accent-color: #4a90e2;
		cursor: pointer;
	}
	.sf-bar :global(.fhint) {
		font-size: 12px;
		color: #aaa;
		padding-bottom: 7px;
	}
</style>
