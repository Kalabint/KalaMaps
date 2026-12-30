<script module lang="ts">
	/** Canvas px, from its left edge at window x `canvasLeft`, under the desktop column
	 *  `el` while it floats over the map (`floating`: a panel is open, not a phone). */
	export function sidebarCover(el: Element | undefined, floating: boolean, canvasLeft: number) {
		return floating && el ? el.getBoundingClientRect().right - canvasLeft : 0;
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import BottomDock from '$lib/components/BottomDock.svelte';
	import { noticeClear } from '$lib/notices/place';

	let {
		panelOpen = false,
		scrollablePanel = false,
		header,
		line,
		panel,
		bottom,
		dock,
		band,
		insetBottom = 0,
		el = $bindable()
	}: {
		panelOpen?: boolean;
		scrollablePanel?: boolean;
		header: Snippet;
		/** Under the header while no panel is open: it does not count as covering the map. */
		line?: Snippet;
		panel?: Snippet;
		bottom?: Snippet;
		/** The selected drive's details: fixed above the bottom menu, outside the scroll. */
		dock?: Snippet;
		/** A phone's resizable band over the drive card: the page brings its own height and grab strip. */
		band?: Snippet;
		/** Desktop only: px the column leaves free at the bottom for a full-width band. */
		insetBottom?: number;
		/** The column itself: what covers the map on desktop while a panel is open. */
		el?: HTMLDivElement;
	} = $props();
</script>

<div
	bind:this={el}
	use:noticeClear={panelOpen ? 'side' : null}
	class="sidebar ui-container"
	class:panel-open={panelOpen}
	style="--bar-max: 500px"
	style:bottom={insetBottom ? `${insetBottom + 10}px` : undefined}
	style:height={insetBottom ? `calc(100dvh - ${insetBottom + 40}px)` : undefined}
>
	<div class="sidebar-header">
		{@render header()}
	</div>

	{#if line && !panelOpen}
		<div class="header-line km-scroll">{@render line()}</div>
	{/if}

	{#if panelOpen && panel}
		<!-- km-scroll (app.css): the app's shared scrollbar; only bites when this scrolls. -->
		<div
			class="panel-container"
			class:scrollable={scrollablePanel}
			class:km-scroll={scrollablePanel}
		>
			{@render panel()}
		</div>
	{/if}

	{#if bottom || dock || band}
		<div class="bottom-slot" use:noticeClear>
			{@render band?.()}
			{#if dock}<BottomDock>{@render dock()}</BottomDock>{/if}
			{@render bottom?.()}
		</div>
	{/if}
</div>

<style>
	.ui-container {
		z-index: 1000;
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		display: flex;
		flex-direction: column;
		pointer-events: none;
	}

	.sidebar {
		pointer-events: none;
		width: 100%;
		height: 100%;
		display: flex;
		flex-direction: column;
		background: transparent;
		color: var(--km-text);
	}

	@media (min-width: 1024px) {
		.sidebar {
			width: 400px;
			position: absolute;
			left: 40px;
			top: 30px;
			bottom: 30px;
			height: calc(100vh - 60px);
			height: calc(100dvh - 60px);
			border-radius: 12px;
			overflow: hidden;
		}
		.sidebar.panel-open {
			pointer-events: auto;
		}
		.sidebar .panel-container {
			width: 100%;
		}
		.sidebar .sidebar-header :global(.top-bar) {
			max-width: 100%;
		}
	}
	/* What stands on the map beside the column (card, scale, legends) starts at its right edge. It is
	   there with the panel open or not: the header and the bottom menu stay. */
	@media (min-width: 1024px) {
		:global(.page-container:has(> .sidebar)) {
			--km-column: 440px;
			/* The scale's width and its gaps: a centred card stays right of it. */
			--km-scale-room: 120px;
		}
		/* With no panel open the middle of the free map is half a column further left. */
		:global(.page-container:has(> .sidebar:not(.panel-open))) {
			--km-panel-gone: 220px;
		}
	}
	/* A low window: the column takes the margins too. */
	@media (min-width: 1024px) and (max-height: 500px) {
		.sidebar {
			top: 8px;
			bottom: 8px;
			height: calc(100vh - 16px);
			height: calc(100dvh - 16px);
		}
	}

	.sidebar-header {
		padding: 0;
		border-bottom: 1px solid var(--km-divider);
		background-color: var(--km-surface);
		pointer-events: auto;
		position: relative;
		flex-shrink: 0;
	}

	.sidebar-header :global(.top-bar) {
		background-color: var(--km-surface);
	}

	/* Rounded below as the column is above; scrolls where the window is too low for it. */
	.header-line {
		flex: 0 1 auto;
		min-height: 0;
		overflow-y: auto;
		background-color: var(--km-surface-sunk);
		border-radius: 0 0 12px 12px;
		pointer-events: auto;
	}

	.panel-container {
		background-color: var(--km-surface-sunk);
		flex: 1 1 auto;
		pointer-events: auto;
		position: relative;
	}

	.bottom-slot {
		margin-top: auto;
		pointer-events: auto;
	}

	.panel-container:not(.scrollable) {
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}

	.panel-container.scrollable {
		overflow-y: auto;
		padding: 12px 16px;
	}

	/* DatePanel is .side-panel: absolute, 300px wide, top 10px, radius 4px,
	   shadow. DevicePanel is bg-neutral-800 shadow-sm. Docked here they fill the
	   column and let it paint the surface. Direct children only: trip-replay
	   nests DatePanel in its own scroller. Not .scrollable: sizes to content. */
	.panel-container:not(.scrollable) > :global(.side-panel),
	.panel-container:not(.scrollable) > :global(.device-panel) {
		position: static;
		flex: 1 1 auto;
		min-height: 0;
		width: 100%;
		border-radius: 0;
		background: transparent;
		box-shadow: none;
	}
</style>
