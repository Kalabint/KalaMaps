<script lang="ts">
	import { createEventDispatcher, onMount } from 'svelte';
	import { searchQuery } from '$lib/stores/search';

	const dispatch = createEventDispatcher();

	/** The left button opens the device list; heatmap and travel-time rebind toggleDevices and pass their own icon. */
	export let leftIcon = 'groups';
	export let leftTitle = 'Devices';
	/** The device list is open: the button shows the map icon. */
	export let devicesOpen = false;
	/** null hides the button; heatmap passes its own icon and title. */
	export let rightIcon: string | null = 'schedule';
	export let rightTitle = 'Time range';
	/** null hides the button; boolean renders it with active state (map only) */
	export let routing: boolean | null = null;
	/** null hides the button; boolean renders it with active state (map only) */
	export let pointRoute: boolean | null = null;
	/** null hides the button; boolean renders it with active state (map only, only while following) */
	export let fuposta: boolean | null = null;

	let isMobileView = false;

	onMount(() => {
		const mq = window.matchMedia('(max-width: 1023px)');
		const update = () => (isMobileView = mq.matches);
		update();
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	});
</script>

<div class="top-bar" class:mobile={isMobileView}>
	<button
		class="icon-button"
		aria-label="Toggle devices"
		title={devicesOpen ? 'Close device list' : leftTitle}
		on:click={() => dispatch('toggleDevices')}
	>
		<span class="material-icons">{devicesOpen ? 'map' : leftIcon}</span>
	</button>

	<div class="search-container">
		{#if $$slots.center}
			<!-- Pages without device search (statistics tools) fill this with their own control. -->
			<slot name="center" />
		{:else}
			<input
				class="search-input"
				type="text"
				placeholder="Search Devices"
				bind:value={$searchQuery}
			/>
		{/if}
	</div>

	{#if pointRoute !== null}
		<button
			class="icon-button"
			class:active={pointRoute}
			aria-label="Toggle point route"
			title="Click a track point to show only its trip"
			on:click={() => dispatch('togglePointRoute')}
		>
			<span class="material-icons">route</span>
		</button>
	{/if}

	{#if routing !== null}
		<button
			class="icon-button"
			class:active={routing}
			aria-label="Toggle routing"
			title="Plan a route"
			on:click={() => dispatch('toggleRouting')}
		>
			<span class="material-icons">directions</span>
		</button>
	{/if}

	{#if fuposta !== null}
		<button
			class="icon-button"
			class:active={fuposta}
			aria-label="Toggle speed statistics"
			title="Speed statistics"
			on:click={() => dispatch('toggleFuposta')}
		>
			<span class="material-icons">query_stats</span>
		</button>
	{/if}

	{#if rightIcon !== null}
		<button
			class="icon-button"
			aria-label="Toggle dates"
			title={rightTitle}
			on:click={() => dispatch('toggleDates')}
		>
			<span class="material-icons">{rightIcon}</span>
		</button>
	{/if}
</div>

<style>
	.top-bar {
		display: flex;
		align-items: center;
		height: 56px;
		width: 100%;
		background-color: #2a2a2a;
		color: #eee;
		padding: 0 16px;
		box-sizing: border-box;
		gap: 8px;
	}

	.search-container {
		flex: 1;
		min-width: 0;
	}

	.search-input {
		width: 100%;
		height: 36px;
		padding: 0 12px;
		border: 1px solid #444;
		border-radius: 4px;
		background-color: #3a3a3a;
		color: #fff;
		font-size: 14px;
		box-sizing: border-box;
	}

	.search-input:focus {
		outline: none;
		border-color: #666;
		background-color: #444;
	}

	.icon-button {
		background: none;
		border: none;
		color: #eee;
		padding: 8px;
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		border-radius: 4px;
		flex-shrink: 0;
	}

	.icon-button .material-icons {
		font-size: 24px;
	}

	/* Mobile styles */
	.top-bar.mobile {
		padding: 0 4px;
	}

	.top-bar.mobile .search-input {
		height: 36px;
	}
	.icon-button.active {
		color: #3b82f6;
	}
</style>
