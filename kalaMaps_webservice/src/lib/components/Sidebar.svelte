<script lang="ts">
	import TopBar from '$lib/components/TopBar.svelte';
	import SidebarLayout from '$lib/components/SidebarLayout.svelte';
	import DevicePanel from '$lib/components/map/DevicePanel.svelte';
	import DatePanel from '$lib/components/map/DatePanel.svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import SearchPopup from '$lib/components/SearchPopup.svelte';
	import { selectedDeviceIDs as selectedDeviceIDsStore } from '$lib/stores/devices';
	import { searchQuery, filterDevices } from '$lib/stores/search';
	import { routingMode } from '$lib/stores/ui';
	import { get } from 'svelte/store';
	import { onMount } from 'svelte';

	let {
		devices = [],
		t_start = $bindable(),
		t_end = $bindable()
	}: {
		devices?: {
			deviceId?: number;
			id?: number;
			name?: string;
			uniqueId?: string;
			disabled?: boolean;
		}[];
		t_start: Date;
		t_end: Date;
	} = $props();

	let devicePanelOpen = $state(false);
	let datePanelOpen = $state(false);
	let isInitialized = $state(false);
	let isMobileView = $state(false);

	let panelOpen = $derived(devicePanelOpen || datePanelOpen);
	let filteredDevices = $derived(filterDevices(devices, $searchQuery));
	let showSearchPopup = $derived(
		$searchQuery.trim() !== '' && !devicePanelOpen && filteredDevices.length > 0
	);

	function handleSetAll() {
		selectedDeviceIDsStore.set(devices.map((d) => (d.deviceId ?? d.id) as number));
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

	onMount(() => {
		const mq = window.matchMedia('(max-width: 1023px)');
		const update = () => {
			const wasMobile = isMobileView;
			isMobileView = mq.matches;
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

<SidebarLayout {panelOpen}>
	{#snippet header()}
		<TopBar
			routing={$routingMode}
			on:toggleRouting={() => {
				const entering = !get(routingMode);
				routingMode.update((mode: boolean) => !mode);
				if (entering) {
					devicePanelOpen = false;
					datePanelOpen = false;
				}
			}}
			on:toggleDevices={() => {
				devicePanelOpen = !devicePanelOpen;
				if (devicePanelOpen) datePanelOpen = false;
			}}
			on:toggleDates={() => {
				datePanelOpen = !datePanelOpen;
				if (datePanelOpen) devicePanelOpen = false;
			}}
		/>
	{/snippet}

	{#snippet panel()}
		{#if devicePanelOpen}
			<DevicePanel
				devices={$searchQuery.trim() !== '' ? filteredDevices : devices}
				on:close={() => (devicePanelOpen = false)}
				on:setAll={handleSetAll}
				on:setNone={handleSetNone}
				on:toggleDevice={handleToggleDevice}
			/>
		{:else if datePanelOpen}
			<DatePanel bind:t_start bind:t_end onclose={() => (datePanelOpen = false)} />
		{/if}
	{/snippet}

	{#snippet extras()}
		<SearchPopup
			devices={filteredDevices}
			visible={showSearchPopup}
			on:switchToDevicePanel={() => {
				devicePanelOpen = true;
				datePanelOpen = false;
			}}
		/>
	{/snippet}

	{#snippet bottom()}
		<BottomMenu
			on:toggleDates={() => {
				datePanelOpen = !datePanelOpen;
				if (datePanelOpen) devicePanelOpen = false;
			}}
		/>
	{/snippet}
</SidebarLayout>

<style>
	:global(.panel-container) :global(.date-panel),
	:global(.panel-container) :global(.device-panel) {
		position: static;
		inset: 0;
		width: 100%;
		height: 100%;
		border-radius: 0;
		background: #1e1e1e;
		color: #eee;
		box-shadow: none;
	}

	:global(.panel-container) :global(.date-panel .close-button),
	:global(.panel-container) :global(.device-panel .close-button) {
		position: absolute;
		top: 8px;
		right: 8px;
	}
</style>
