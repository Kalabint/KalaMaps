<script lang="ts">
	import TopBar from '$lib/components/TopBar.svelte';
	import DevicePanel from '$lib/components/map/DevicePanel.svelte';
	import DatePanel from '$lib/components/map/DatePanel.svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import SearchPopup from '$lib/components/SearchPopup.svelte';
	// Store for selected device IDs (shared across app)
	import { selectedDeviceIDs as selectedDeviceIDsStore } from '$lib/stores/devices';
	import { searchQuery, filterDevices } from '$lib/stores/search';

	// Props to receive data from the page
	export let devices: any[] = [];
	export let selectedDeviceIDs: number[] = [];
	export let t_start: Date;
	export let t_end: Date;

	// State to manage panel visibility
	// Initialize based on viewport, but allow user to change it
	let devicePanelOpen: boolean;
	let datePanelOpen = false;
	let isInitialized = false;

	// Reactive helper
	$: panelOpen = devicePanelOpen || datePanelOpen;

	// Sync exported prop with shared store so child panels receive fresh data
	$: selectedDeviceIDs = $selectedDeviceIDsStore;

	// Filter devices based on search query
	$: filteredDevices = filterDevices(devices, $searchQuery);

	// Show search popup when search is active and device panel is not open
	$: showSearchPopup = $searchQuery.trim() !== '' && !devicePanelOpen && filteredDevices.length > 0;

	// --- DevicePanel interaction handlers ---
	function handleSetAll() {
		// Select all device IDs present in the current devices list
		selectedDeviceIDsStore.set(devices.map((d) => d.deviceId ?? d.id));
	}

	function handleSetNone() {
		selectedDeviceIDsStore.set([]);
	}

	function handleToggleDevice(event: CustomEvent<{ deviceId: number; checked: boolean }>) {
		const { deviceId, checked } = event.detail;
		selectedDeviceIDsStore.update((ids) => {
			if (checked) {
				return ids.includes(deviceId) ? ids : [...ids, deviceId];
			} else {
				return ids.filter((id) => id !== deviceId);
			}
		});
	}

	// --- viewport helper for mobile/desktop classes ---
	import { onMount } from 'svelte';
	let isMobileView = false;
	onMount(() => {
		const mq = window.matchMedia('(max-width: 1023px)');
		const update = () => {
			const wasMobile = isMobileView;
			isMobileView = mq.matches;

			// Only set the initial state if not already initialized
			// or if switching between mobile/desktop for the first time
			if (!isInitialized || (wasMobile !== isMobileView && !isInitialized)) {
				devicePanelOpen = !isMobileView;
				isInitialized = true;
			}
		};
		update();
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	});
</script>

<div
	class="sidebar ui-container"
	class:mobile={isMobileView}
	class:desktop={!isMobileView}
	class:open={panelOpen}
	style="--bar-max: 500px"
>
	<div class="sidebar-header">
		<TopBar
			on:toggleDevices={() => {
				// If device panel is already open, hide it; otherwise show it and hide date panel
				devicePanelOpen = !devicePanelOpen;
				if (devicePanelOpen) datePanelOpen = false;
			}}
			on:toggleDates={() => {
				datePanelOpen = !datePanelOpen;
				if (datePanelOpen) devicePanelOpen = false;
			}}
		/>
	</div>
	{#if panelOpen}
		<div class="panel-container">
			{#if devicePanelOpen}
				<DevicePanel
					devices={$searchQuery.trim() !== '' ? filteredDevices : devices}
					on:close={() => (devicePanelOpen = false)}
					on:setAll={handleSetAll}
					on:setNone={handleSetNone}
					on:toggleDevice={handleToggleDevice}
				/>
			{:else if datePanelOpen}
				<DatePanel bind:t_start bind:t_end on:close={() => (datePanelOpen = false)} />
			{/if}
		</div>
	{/if}

	<SearchPopup 
		devices={filteredDevices}
		visible={showSearchPopup}
		on:switchToDevicePanel={() => {
			devicePanelOpen = true;
			datePanelOpen = false;
		}}
	/>

	<!-- Bottom navigation strip always visible -->
	<BottomMenu
		on:toggleDates={() => {
			datePanelOpen = !datePanelOpen;
			if (datePanelOpen) devicePanelOpen = false;
		}}
	/>
</div>

<style>
	.sidebar {
		/* Mobile: full-width overlay */
		pointer-events: none; /* clicks pass to map when closed */
		width: 100%;
		height: 100%;
		display: flex;
		flex-direction: column;
		background: transparent;
		color: #eee;
	}

	/* Desktop column */
	@media (min-width: 1024px) {
		/* Make the sidebar wider on desktop and float it */
		.sidebar.desktop {
			width: 400px;
			left: 40px;
			top: 30px;
			bottom: 30px;
			height: calc(100vh - 60px);
			right: auto; /* Important to override .ui-container */
			border-radius: 12px; /* For a modern, rounded look */
			overflow: hidden; /* Clip child elements to the rounded corners */
		}
		.sidebar.desktop .panel-container {
			width: 100%;
		}
	}

	/* Force TopBar to fill sidebar width on desktop */
	@media (min-width: 1024px) {
		.sidebar.desktop .sidebar-header :global(.top-bar) {
			max-width: 100%;
		}
	}

	/* Mobile full-width overlay already handled by default 100% width */

	.sidebar-header {
		padding: 0;
		border-bottom: 1px solid #374151; /* divider line */
		background-color: #2a2a2a;
	}

	.sidebar-header :global(.top-bar) {
		background-color: #2a2a2a;
	}

	/* Interactive areas override pointer events */
	.sidebar-header,
	.bottom-menu,
	.panel-container {
		pointer-events: auto;
	}

	.panel-container {
		background-color: #1e1e1e;
		flex: 1 1 auto;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		position: relative; /* for any absolute children */
	}

	/* Ensure DatePanel renders inline inside sidebar rather than floating overlay */
	/* Style both panels consistently in sidebar */
	.panel-container :global(.date-panel),
	.panel-container :global(.device-panel) {
		position: static;
		inset: 0;
		width: 100%;
		height: 100%;
		border-radius: 0;
		background: #1e1e1e;
		color: #eee;
		box-shadow: none;
	}

	.panel-container :global(.date-panel .close-button),
	.panel-container :global(.device-panel .close-button) {
		position: absolute;
		top: 8px;
		right: 8px;
	}

	/* Ensure components in the container can be interacted with */
	.ui-container > :global(*) {
		pointer-events: auto;
	}

	.ui-container {
		z-index: 1000; /* Ensure UI above map */
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		display: flex;
		flex-direction: column;
		/* Let UI handle interactions itself */
	}

	/* Ensure components in the container can be interacted with */
	.ui-container > :global(*) {
		pointer-events: auto;
	}
</style>
