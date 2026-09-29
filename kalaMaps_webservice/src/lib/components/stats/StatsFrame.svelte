<!--
  The statistics layout (Traccar-Reports style), placed inside a MapShell: a
  filter bar over the map, the tool menu rail left of it (desktop), the bottom
  menu and, on a phone, the tool sheet. The map insets it needs come back
  through the bindable props.
-->
<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import StatsMenuSheet from './StatsMenuSheet.svelte';
	import StatsRail from './StatsRail.svelte';

	const RAIL_W = 280;
	const RAIL_MINI_W = 56;
	/** The map sidebar's desktop width (SidebarLayout). */
	const PANEL_W = 400;
	const MINI_KEY = 'km_stats_rail_mini';
	const PANEL_HIDDEN_KEY = 'km_stats_panel_hidden';
	/** BottomMenu's height on a phone, where it floats over the map. */
	const MOBILE_MENU_H = 56;

	let {
		current,
		filters = undefined,
		panel = undefined,
		summary = undefined,
		filtersOpen = $bindable(true),
		busy = false,
		menuOpen = $bindable(false),
		isMobile = $bindable(false),
		insetTop = $bindable(0),
		insetLeft = $bindable(0),
		insetBottom = $bindable(0)
	}: {
		/** The open tool's href (STATS_TOOLS). */
		current: string;
		/** Filter bar over the map. Omitted on a hub page that has no selection yet. */
		filters?: Snippet;
		/** Desktop: the page's controls and results in a column right of the rail, in place of the filter bar. */
		panel?: Snippet;
		/** Phone: one line standing in for the filter bar while filtersOpen is false. */
		summary?: Snippet;
		filtersOpen?: boolean;
		/** A result is on screen; the rail collapses to its icons when this turns true. */
		busy?: boolean;
		menuOpen?: boolean;
		isMobile?: boolean;
		insetTop?: number;
		insetLeft?: number;
		insetBottom?: number;
	} = $props();

	let filtersH = $state(0);
	let mini = $state(false);
	let railW = $derived(isMobile ? 0 : mini ? RAIL_MINI_W : RAIL_W);
	/**
	 * A page that supplies BOTH `panel` and `filters` (MapWorkspace's control
	 * panel, doubling as the mobile filter bar) keeps the existing mobile
	 * behaviour: the panel is desktop-only and `filters`+`summary` cover the
	 * phone. A page with ONLY `panel` — a hub with no map underneath, e.g.
	 * Pulse — has no fallback to drop into, so its panel must render on mobile
	 * too or the page is just the bottom nav over nothing. Previously
	 * `!isMobile` suppressed it unconditionally; Pulse was the one page whose
	 * entire content is `panel`, so it alone went blank at 390px.
	 */
	let hasPanel = $derived(panel !== undefined && (!isMobile || filters === undefined));
	/** True when the panel is standing in for the whole phone screen (no rail, no side handle). */
	let panelFullScreen = $derived(hasPanel && isMobile);
	let panelHidden = $state(false);
	let panelW = $derived(hasPanel && !isMobile && !panelHidden ? PANEL_W : 0);

	function toggleMini() {
		mini = !mini;
		localStorage.setItem(MINI_KEY, mini ? '1' : '0');
	}

	function togglePanel() {
		panelHidden = !panelHidden;
		localStorage.setItem(PANEL_HIDDEN_KEY, panelHidden ? '1' : '0');
	}

	$effect(() => {
		insetTop = hasPanel ? 0 : filtersH;
		// Full-screen mobile panel has no rail beside it; the fixed BottomMenu
		// sits below it rather than to its side.
		insetLeft = panelFullScreen ? 0 : railW + panelW;
		insetBottom = isMobile ? MOBILE_MENU_H : 0;
	});

	onMount(() => {
		mini = localStorage.getItem(MINI_KEY) === '1';
		panelHidden = localStorage.getItem(PANEL_HIDDEN_KEY) === '1';
		const mq = window.matchMedia('(max-width: 1023px)');
		const update = () => (isMobile = mq.matches);
		update();
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	});

	let wasBusy = false;
	$effect(() => {
		if (busy && !wasBusy) mini = true;
		wasBusy = busy;
	});
</script>

{#if hasPanel && panelFullScreen}
	<!-- Phone, panel-only page: the panel IS the screen. No rail offset, no
	     hide handle (there is nothing beside it to reveal), and its own
	     bottom padding clears the fixed BottomMenu below. -->
	<div class="sf-panel sf-panel-full km-scroll">
		{@render panel?.()}
	</div>
{:else if hasPanel}
	<!-- Hidden, not unmounted: the panel keeps its search, scroll and open parts. -->
	<div
		class="sf-panel km-scroll"
		style:left="{railW}px"
		style:width="{PANEL_W}px"
		style:display={panelHidden ? 'none' : undefined}
	>
		{@render panel?.()}
	</div>
	<button
		class="sf-panel-handle"
		style:left="{railW + panelW}px"
		title={panelHidden ? 'Show the panel' : 'Hide the panel'}
		aria-label={panelHidden ? 'Show the panel' : 'Hide the panel'}
		onclick={togglePanel}
	>
		<span class="material-icons">{panelHidden ? 'chevron_right' : 'chevron_left'}</span>
	</button>
{:else if filters}
	<div class="sf-filters" style:left="{railW}px" bind:clientHeight={filtersH}>
		{#if isMobile && summary && !filtersOpen}
			<button class="sf-summary" title="Change the selection" onclick={() => (filtersOpen = true)}>
				<span class="sf-summary-text">{@render summary()}</span>
				<span class="material-icons">edit</span>
			</button>
		{:else}
			<div class="sf-bar">
				{@render filters()}
			</div>
		{/if}
	</div>
{/if}

{#if isMobile}
	<BottomMenu />
	{#if menuOpen}
		<StatsMenuSheet {current} on:close={() => (menuOpen = false)} />
	{/if}
{:else}
	<div class="sf-rail" style:width="{railW}px">
		<div class="sf-rail-body km-scroll">
			<StatsRail {current} {mini} onToggle={toggleMini} />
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
		border-bottom: 1px solid #525252;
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
	.sf-panel {
		position: absolute;
		top: 0;
		bottom: 0;
		z-index: 1000;
		overflow-y: auto;
		background: #1e1e1e;
		border-right: 1px solid #525252;
		color: #eee;
	}
	/* Phone, panel-only page: full width, no side border, and padding-bottom
	   clearing the fixed BottomMenu (56px) so the last row isn't hidden under it. */
	.sf-panel-full {
		left: 0;
		right: 0;
		width: auto;
		border-right: none;
		padding-bottom: 56px;
	}
	/* Tab on the panel's outer edge, over the map (Google Maps' side-panel handle). */
	.sf-panel-handle {
		position: absolute;
		top: 50%;
		z-index: 1001;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 48px;
		margin-top: -24px;
		padding: 0;
		background: #1e1e1e;
		border: 1px solid #525252;
		border-left: none;
		border-radius: 0 6px 6px 0;
		color: #ccc;
		cursor: pointer;
	}
	.sf-panel-handle:hover {
		color: #fff;
		background: #2a2a2a;
	}
	.sf-panel-handle .material-icons {
		font-size: 20px;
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
		border-right: 1px solid #525252;
		color: #eee;
	}
	.sf-rail-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
	}

	/* Filter bar fields, shared by every statistics page. */
	:is(.sf-bar, .sf-panel) :global(.seg) {
		display: flex;
		gap: 4px;
	}
	:is(.sf-bar, .sf-panel) :global(.fld) {
		display: flex;
		flex-direction: column;
		gap: 2px;
		font-size: 11px;
		color: #999;
	}
	:is(.sf-bar, .sf-panel) :global(.fld select) {
		min-width: 190px;
		padding: 6px 8px;
		background: #2a2a2a;
		color: #eee;
		border: 1px solid #444;
		border-radius: 4px;
		font-size: 13px;
	}
	:is(.sf-bar, .sf-panel) :global(.fld input[type='range']) {
		min-width: 160px;
		accent-color: #4a90e2;
		cursor: pointer;
	}
	:is(.sf-bar, .sf-panel) :global(.fhint) {
		font-size: 12px;
		color: #aaa;
		padding-bottom: 7px;
	}
</style>
