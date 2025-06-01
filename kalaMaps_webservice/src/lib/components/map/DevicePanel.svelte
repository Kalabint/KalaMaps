<script lang="ts">
	console.log('[DevicePanel] Script executing');
	import { get } from 'svelte/store'; 
	import { createEventDispatcher } from 'svelte'; // Removed onMount
	// Import stores
	import { followDevice } from '$lib/stores/shared'; 
	// --- Removed SMUI Imports ---
	// import Switch from '@smui/switch'; 
	// import FormField from '@smui/form-field'; 
	// import List, { Item } from '@smui/list'; 
	// --- Skeleton Imports ---
	import { Switch } from '@skeletonlabs/skeleton-svelte';
	// --- End Imports ---
	import Icon from '@smui/icon-button'; // Keep Icon for follow button

	// Props
	export let devices: { deviceId: number; name?: string; disabled?: boolean }[] = []; 
	export let selectedDeviceIDs: number[] = []; // Prop remains for initial state and count

	// Updated dispatcher type
	const dispatch = createEventDispatcher<{close: void, setAll: void, setNone: void, toggleDevice: {deviceId: number, checked: boolean}}>();

	// Removed switchInstances variable

	// Subscribe to followDevice store to reactively update icons
	let currentFollowedDeviceId: number | null = null;
	followDevice.subscribe((value: number | null) => { 
		currentFollowedDeviceId = value;
	});

	// Dispatch events instead of modifying prop
	function selectAllDevices() {
		dispatch('setAll');
	}

	function deselectAllDevices() {
		dispatch('setNone');
	}

	// --- Simplified Change Handler for Skeleton Switch ---
	/*
	function handleSkeletonSwitchChange(event: CustomEvent<boolean>, deviceId: number) {
		// Skeleton's onCheckedChange provides the boolean state directly in event.detail
		const checked = event.detail;
		console.log(`[DevicePanel] handleSkeletonSwitchChange for ${deviceId}: ${checked}`); 
		dispatch('toggleDevice', { deviceId, checked });
	}
	*/
	// --- End Change Handler ---

	function toggleFollowDevice(deviceId: number) {
		followDevice.update((current: number | null) => (current === deviceId ? null : deviceId)); 
	}

	function closePanel() {
		dispatch('close');
	}

	// Removed onMount logic

</script>

<div class="side-panel device-panel bg-white p-2 shadow-md rounded border border-neutral-300 dark:bg-neutral-800 dark:border-neutral-700">
	<button class="close-button" on:click={closePanel} title="Close Devices">×</button>
	<h3 class="text-center font-bold mb-2">Devices</h3>
	<div class="panel-controls device-controls flex justify-between mb-2">
		 <button class="btn btn-sm variant-filled" on:click={selectAllDevices} disabled={devices.length === 0}>All</button>
		 <button class="btn btn-sm variant-filled" on:click={deselectAllDevices} disabled={devices.length === 0}>None</button>
	</div>
	<ul class="device-list list-none p-0 m-0 overflow-y-auto flex-grow border border-neutral-300 dark:border-neutral-700 rounded min-h-[50px] max-h-[300px]">
		{#each devices as device (device.deviceId)}
			<li class="device-item flex items-center justify-between p-1 border-b border-neutral-200 dark:border-neutral-600 last:border-b-0">
				<div class="device-content flex items-center flex-grow mr-2">
					<Switch 
						name={`device-${device.deviceId}`}
						checked={selectedDeviceIDs.includes(device.deviceId)}
						onCheckedChange={(e: any) => dispatch('toggleDevice', { deviceId: device.deviceId, checked: e.detail })}
						disabled={device.disabled}
					/>
					<label class="device-label-text ml-2 truncate text-sm">
						{device.name ?? 'Unnamed'} (ID: {device.deviceId})
						{#if device.disabled}
							<span class="device-disabled italic text-neutral-500 ml-1">(disabled)</span>
						{/if}
					</label>
				</div>
				<button 
					class="follow-button flex-shrink-0" 
					on:click={() => toggleFollowDevice(device.deviceId)}
					title={currentFollowedDeviceId === device.deviceId ? 'Stop Following' : 'Follow Device'}
				>
					<Icon class="material-icons text-lg">
						{currentFollowedDeviceId === device.deviceId ? 'near_me' : 'near_me_disabled'}
					</Icon>
				</button>
			</li>
		{:else}
			<li class="no-items-li p-2 text-center text-neutral-500 italic">
			    <p class="no-items">No devices available.</p>
			</li>
		{/each}
	</ul>
	<p class="text-xs text-center mt-2">(Visible: {selectedDeviceIDs.length} / {devices.length})</p>
</div>

<style>
	/* Minimal styles - rely mostly on Tailwind/Skeleton */
	.side-panel {
	        position: absolute;
	        top: 10px;
	        left: 10px;
	        width: 250px; 
	        z-index: 10;
	        display: flex;
	        flex-direction: column;
	        max-height: calc(100vh - 20px);
	}
	
	.close-button {
		position: absolute;
		top: 5px;
		right: 5px;
		background: none;
		border: none;
		font-size: 18px;
		cursor: pointer;
		padding: 0;
		line-height: 1;
		color: var(--theme-font-color-base); /* Use theme variable */
	}
	
	.follow-button {
		background: none; 
		border: none; 
		padding: 0; 
		cursor: pointer; 
		line-height: 1; 
	}
	
	/* Style the SMUI icon if kept */
	.follow-button .material-icons {
		color: var(--theme-font-color-secondary); /* Use theme variable */
		vertical-align: middle; 
	}
	.follow-button:hover .material-icons {
		color: var(--theme-font-color-base); /* Use theme variable */
	}
	
	/* Add custom scrollbar styling if desired */
	.device-list {
		list-style-type: none;
	}
	.device-list::-webkit-scrollbar {
	        width: 6px;
	}
	.device-list::-webkit-scrollbar-track {
	        background: transparent;
	}
	.device-list::-webkit-scrollbar-thumb {
	        background-color: var(--theme-color-secondary-400); /* Use theme variable */
	        border-radius: 3px;
	}

</style> 
