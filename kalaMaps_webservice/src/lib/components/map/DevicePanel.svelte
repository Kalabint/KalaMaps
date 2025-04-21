<script lang="ts">
	import { writable, get } from 'svelte/store'; // Import get if needed for toggleAll
	import { createEventDispatcher } from 'svelte';
	import { followDevice } from '$lib/stores'; // Import the followDevice store

	// Props
	export let devices: { deviceId: number; name?: string; disabled?: boolean }[] = []; // Expect array of device objects
	export let visibleDeviceIdsArray: number[] = []; // Use two-way binding in parent: bind:visibleDeviceIdsArray

	const dispatch = createEventDispatcher();

	// Subscribe to followDevice store to reactively update icons
	let currentFollowedDeviceId: number | null = null;
	followDevice.subscribe(value => {
		currentFollowedDeviceId = value;
	});

	function selectAllDevices() {
		visibleDeviceIdsArray = devices.map(d => d.deviceId);
	}

	function deselectAllDevices() {
		visibleDeviceIdsArray = [];
	}

	function toggleFollowDevice(deviceId: number) {
		// event.stopPropagation(); // No need for event if called directly
		followDevice.update(current => (current === deviceId ? null : deviceId));
	}

	function closePanel() {
		dispatch('close');
	}
</script>

<div class="side-panel device-panel">
	<button class="close-button" on:click={closePanel} title="Close Devices">×</button>
	<h3>Devices</h3>
	<div class="panel-controls device-controls">
		 <button on:click={selectAllDevices} disabled={devices.length === 0}>All</button>
		 <button on:click={deselectAllDevices} disabled={devices.length === 0}>None</button>
	</div>
	<div class="panel-list device-list">
		{#each devices as device (device.deviceId)}
			<div class="list-item-container">
				<label class="device-label">
					<input 
						type="checkbox" 
						bind:group={visibleDeviceIdsArray} 
						value={device.deviceId}
					/>
					<span class="device-name">{device.name ?? 'Unnamed'} (ID: {device.deviceId})</span>
					{#if device.disabled}<span class="device-disabled"> (disabled)</span>{/if}
				</label>
				<button 
					class="follow-button material-icons" 
					on:click={() => toggleFollowDevice(device.deviceId)} 
					title={currentFollowedDeviceId === device.deviceId ? 'Stop Following' : 'Follow Device'}
				>
					{currentFollowedDeviceId === device.deviceId ? 'near_me' : 'near_me_disabled'}
				</button>
			</div>
		{:else}
			<p class="no-items">No devices available.</p>
		{/each}
	</div>
	<p>Visible: {visibleDeviceIdsArray.length} / {devices.length}</p>
</div>

<style>
	/* Device Panel Specific Styles */
	.device-panel {
		top: 10px;
		left: 10px;
		width: 250px; /* Increased width slightly */
		background: white;
	}

	.device-panel h3 {
		margin-top: 0;
		margin-bottom: 10px;
		font-size: 16px;
		text-align: center;
	}

	.panel-controls {
		display: flex;
		justify-content: space-between;
		margin-bottom: 10px;
	}

	 .panel-controls button {
		 /* Inherits base button styles if defined globally or in parent */
		 /* Or add specific styles here */
		 padding: 4px 8px;
		 font-size: 12px;
	 }

	.device-list {
		overflow-y: auto; /* Make list scrollable */
		flex-grow: 1;
		border: 1px solid #ccc;
		padding: 5px;
		background: #fff;
		min-height: 50px;
		max-height: 300px; /* Example max height */
	}

	.device-list label {
		display: block;
		margin-bottom: 4px;
		cursor: pointer;
	}
	.device-list label input {
		margin-right: 5px;
	}

	 .device-panel p {
		margin-top: 10px;
		margin-bottom: 0;
		font-size: 12px;
		text-align: center;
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
	}

	/* Inherit base side-panel styles from parent or define them here/globally */
	.side-panel {
        position: absolute;
        border-radius: 4px;
        padding: 10px;
        box-shadow: 0 2px 4px rgba(0,0,0,0.2);
        z-index: 10;
        display: flex;
        flex-direction: column;
        font-size: 14px;
        max-height: calc(100vh - 20px);
    }

	.list-item-container {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 4px 0; /* Add some padding */
		width: 100%;
	}

	.device-label {
		display: flex;
		align-items: center;
		flex-grow: 1; /* Allow label to take space */
		margin-right: 5px; /* Space before button */
		cursor: pointer;
	}

	.device-label input {
		margin-right: 5px;
	}

	.device-name {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis; /* Prevent long names breaking layout */
	}

	.device-disabled {
		font-style: italic;
		color: #888;
		margin-left: 4px;
	}

	.follow-button {
		background: none;
		border: none;
		cursor: pointer;
		padding: 0 4px; /* Adjust padding */
		font-size: 20px; /* Material icon size */
		line-height: 1;
		color: #555; /* Default icon color */
		flex-shrink: 0; /* Prevent button from shrinking */
	}
	.follow-button:hover {
		color: #000;
	}

	.no-items {
		text-align: center;
		color: #777;
		font-style: italic;
		margin-top: 10px;
	}
</style> 