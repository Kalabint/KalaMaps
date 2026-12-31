<!--
  The insights layout (Traccar-Reports style), placed inside a MapShell: a
  filter bar over the map, the tool menu rail left of it (desktop), the bottom
  menu and, on a phone, the tool sheet. The map insets it needs come back
  through the bindable props.
-->
<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import BottomDock from '$lib/components/BottomDock.svelte';
	import InsightsMenuSheet from './InsightsMenuSheet.svelte';
	import NavRail, { RAIL_MINI_W, RAIL_W } from '../NavRail.svelte';
	import { visibleInsightsTools } from './tools';
	import { PHONE_QUERY } from '$lib/stores/ui';
	import { statsAccess } from '$lib/stores/statsAccess';

	const TOOL_GROUPS = $derived([
		{
			items: visibleInsightsTools($statsAccess).map((t) => ({
				href: t.href,
				icon: t.icon,
				label: t.name,
				title: t.desc
			}))
		}
	]);
	/** The map sidebar's desktop width (SidebarLayout). */
	const PANEL_W = 400;
	const MINI_KEY = 'km_insights_rail_mini';
	/** The rail's width while a drive is open, a choice of its own: '1' = wide. */
	const DRIVE_WIDE_KEY = 'km_insights_rail_drive_wide';
	const PANEL_HIDDEN_KEY = 'km_insights_panel_hidden';
	/** BottomMenu's height on a phone, where it floats over the map. */
	const MOBILE_MENU_H = 56;

	let {
		current,
		filters = undefined,
		panel = undefined,
		summary = undefined,
		dock = undefined,
		drive = false,
		filtersOpen = $bindable(true),
		busy = false,
		menuOpen = $bindable(false),
		isMobile = $bindable(false),
		insetTop = $bindable(0),
		insetLeft = $bindable(0),
		insetBottom = $bindable(0)
	}: {
		/** The open tool's href (INSIGHTS_TOOLS). */
		current: string;
		/** Filter bar over the map. Omitted on a hub page that has no selection yet. */
		filters?: Snippet;
		/** Desktop: the page's controls and results in a column right of the rail, in place of the filter bar. */
		panel?: Snippet;
		/** Phone: one line standing in for the filter bar while filtersOpen is false. */
		summary?: Snippet;
		/** The selected drive's details: fixed above the bottom menu, outside the scroll. On desktop it sits in the rail, and under the panel while the rail is collapsed. */
		dock?: Snippet;
		/** A drive's card is in the dock: the rail starts collapsed, to give chart and map the room. */
		drive?: boolean;
		filtersOpen?: boolean;
		/** A result is on screen; the rail collapses to its icons when this turns true. */
		busy?: boolean;
		menuOpen?: boolean;
		isMobile?: boolean;
		insetTop?: number;
		insetLeft?: number;
		insetBottom?: number;
	} = $props();

	/** False in the server's markup and until the window has been asked. */
	let sized = $state(false);
	let filtersH = $state(0);
	let dockH = $state(0);
	let cardH = $state(0);
	let storedMini = $state(false);
	let storedDriveWide = $state(false);
	let mini = $derived(drive ? !storedDriveWide : storedMini);
	let railW = $derived(isMobile ? 0 : mini ? RAIL_MINI_W : RAIL_W);
	let hasPanel = $derived(!isMobile && panel !== undefined);
	let panelHidden = $state(false);
	let panelW = $derived(hasPanel && !panelHidden ? PANEL_W : 0);
	// The collapsed rail has no room for the card: it goes under the panel, and
	// away with it, where the panel's handle brings both back.
	let cardAway = $derived(mini && panelW === 0);

	function toggleMini() {
		if (drive) {
			storedDriveWide = mini;
			localStorage.setItem(DRIVE_WIDE_KEY, storedDriveWide ? '1' : '0');
		} else {
			storedMini = !storedMini;
			localStorage.setItem(MINI_KEY, storedMini ? '1' : '0');
		}
	}

	function togglePanel() {
		panelHidden = !panelHidden;
		localStorage.setItem(PANEL_HIDDEN_KEY, panelHidden ? '1' : '0');
	}

	let handleTitle = $derived(
		!panelHidden
			? 'Hide the panel'
			: drive && mini
				? 'Show the panel and the drive'
				: 'Show the panel'
	);

	$effect(() => {
		insetTop = hasPanel ? 0 : filtersH;
		insetLeft = railW + panelW;
		insetBottom = isMobile ? MOBILE_MENU_H + dockH : 0;
	});

	onMount(() => {
		storedMini = localStorage.getItem(MINI_KEY) === '1';
		storedDriveWide = localStorage.getItem(DRIVE_WIDE_KEY) === '1';
		panelHidden = localStorage.getItem(PANEL_HIDDEN_KEY) === '1';
		const mq = window.matchMedia(PHONE_QUERY);
		const update = () => (isMobile = mq.matches);
		update();
		sized = true;
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	});

	let wasBusy = false;
	$effect(() => {
		// On a dock page only an open drive collapses the rail (`drive`).
		if (busy && !wasBusy && !dock) storedMini = true;
		wasBusy = busy;
	});
</script>

{#if hasPanel}
	<!-- Hidden, not unmounted: the panel keeps its search, scroll and open parts. -->
	<div
		class="ins-panel km-scroll"
		style:left="{railW}px"
		style:width="{PANEL_W}px"
		style:bottom={mini && cardH ? `${cardH}px` : undefined}
		style:display={panelHidden ? 'none' : undefined}
	>
		{@render panel?.()}
	</div>
	<button
		class="ins-panel-handle"
		style:left="{railW + panelW}px"
		title={handleTitle}
		aria-label={handleTitle}
		onclick={togglePanel}
	>
		<span class="material-icons">{panelHidden ? 'chevron_right' : 'chevron_left'}</span>
		{#if drive && cardAway}<span class="material-icons">route</span>{/if}
	</button>
{:else if filters}
	<div class="ins-filters" style:left="{railW}px" bind:clientHeight={filtersH}>
		{#if isMobile && summary && !filtersOpen}
			<button class="ins-summary" title="Change the selection" onclick={() => (filtersOpen = true)}>
				<span class="ins-summary-text">{@render summary()}</span>
				<span class="material-icons">edit</span>
			</button>
		{:else}
			<div class="ins-bar">
				{@render filters()}
			</div>
			{#if isMobile && summary}
				<button
					class="ins-collapse"
					title="Hide the selection"
					aria-label="Hide the selection"
					onclick={() => (filtersOpen = false)}
				>
					<span class="material-icons">expand_less</span>
				</button>
			{/if}
		{/if}
	</div>
{/if}

{#if isMobile}
	{#if dock}
		<div class="ins-dock" style:bottom="{MOBILE_MENU_H}px" bind:clientHeight={dockH}>
			<BottomDock>{@render dock()}</BottomDock>
		</div>
	{/if}
	<BottomMenu />
	{#if menuOpen}
		<InsightsMenuSheet {current} on:close={() => (menuOpen = false)} />
	{/if}
{:else}
	{#if !sized}
		<!-- The server cannot know the window: a phone's menu is in its markup too. -->
		<div class="ins-first-menu"><BottomMenu /></div>
	{/if}
	<div class="ins-rail" style:width="{railW}px">
		<div class="ins-rail-body km-scroll">
			<NavRail
				title="Insights"
				groups={TOOL_GROUPS}
				active={(href) => href === current}
				{mini}
				onToggle={toggleMini}
			/>
		</div>
		{#if dock}
			<!-- One element in both places, so the card stays folded or open as it was. -->
			<div
				class="ins-card"
				class:aside={mini}
				class:away={cardAway}
				style:width={mini ? `${PANEL_W}px` : undefined}
				bind:clientHeight={cardH}
			>
				<BottomDock>{@render dock()}</BottomDock>
			</div>
		{/if}
		{#if !mini}<BottomMenu anchored />{/if}
	</div>
{/if}

<style>
	.ins-filters {
		position: absolute;
		top: 0;
		right: 0;
		z-index: 1000;
		background: var(--km-surface-sunk);
		border-bottom: 1px solid var(--km-border-field);
		color: var(--km-text);
	}
	.ins-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 10px 14px;
		padding: 10px 14px;
	}
	.ins-summary {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		padding: 10px 14px;
		background: none;
		border: none;
		color: var(--km-text);
		font-size: 14px;
		text-align: left;
		cursor: pointer;
	}
	.ins-summary-text {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.ins-collapse {
		display: flex;
		justify-content: center;
		width: 100%;
		padding: 2px 0;
		background: none;
		border: none;
		border-top: 1px solid var(--km-divider-soft);
		color: var(--km-text-5);
		cursor: pointer;
	}
	.ins-summary .material-icons {
		font-size: 18px;
		color: var(--km-text-5);
	}
	.ins-panel {
		position: absolute;
		top: 0;
		bottom: 0;
		z-index: 1000;
		overflow-y: auto;
		background: var(--km-surface-sunk);
		border-right: 1px solid var(--km-border-field);
		color: var(--km-text);
	}
	/* Tab on the panel's outer edge, over the map (Google Maps' side-panel handle). */
	.ins-panel-handle {
		position: absolute;
		top: 50%;
		z-index: 1001;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 48px;
		margin-top: -24px;
		padding: 0;
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-border-field);
		border-left: none;
		border-radius: 0 6px 6px 0;
		color: var(--km-text-3);
		cursor: pointer;
	}
	/* The device card and the scale start past the handle. */
	@media (min-width: 1024px) {
		:global(.page-container:has(> .ins-panel-handle)) {
			--km-column: 22px;
		}
	}
	.ins-panel-handle:hover {
		color: var(--km-text-strong);
		background: var(--km-surface);
	}
	.ins-panel-handle .material-icons {
		font-size: 20px;
	}
	.ins-rail {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 0;
		z-index: 1000;
		display: flex;
		flex-direction: column;
		background: var(--km-surface-sunk);
		border-right: 1px solid var(--km-border-field);
		color: var(--km-text);
	}
	/* Phone: directly above the floating BottomMenu. */
	.ins-dock {
		position: fixed;
		left: 0;
		right: 0;
		z-index: 1000;
	}
	.ins-rail-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
	}
	.ins-card {
		flex: none;
	}
	/* Beside the collapsed rail, past its border: the foot of the panel column. */
	.ins-card.aside {
		position: absolute;
		bottom: 0;
		left: calc(100% + 1px);
		box-sizing: border-box;
		border-right: 1px solid var(--km-border-field);
	}
	.ins-card.away {
		display: none;
	}

	/* The server's markup is the desktop's: until the script has read the window,
	   a narrow one hides those parts by itself. */
	@media (width < 1024px) {
		.ins-rail,
		.ins-panel,
		.ins-panel-handle {
			display: none !important;
		}
		.ins-filters {
			left: 0 !important;
		}
	}
	@media (min-width: 1024px) {
		.ins-first-menu {
			display: none;
		}
	}

	/* Filter bar fields, shared by every insights page. */
	:is(.ins-bar, .ins-panel) :global(.seg) {
		display: flex;
		gap: 4px;
	}
	:is(.ins-bar, .ins-panel) :global(.fld) {
		display: flex;
		flex-direction: column;
		gap: 2px;
		font-size: 11px;
		color: var(--km-text-muted);
	}
	:is(.ins-bar, .ins-panel) :global(.fld select) {
		min-width: 190px;
		padding: 6px 8px;
		background: var(--km-surface);
		color: var(--km-text);
		border: 1px solid var(--km-border);
		border-radius: 4px;
		font-size: 13px;
	}
	:is(.ins-bar, .ins-panel) :global(.fld input[type='range']) {
		min-width: 160px;
		accent-color: var(--km-accent);
		cursor: pointer;
	}
	:is(.ins-bar, .ins-panel) :global(.fhint) {
		font-size: 12px;
		color: var(--km-text-5);
		padding-bottom: 7px;
	}
</style>
