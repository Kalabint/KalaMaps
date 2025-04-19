<script lang="ts">
	export let allDeviceIdsList: number[] = [];
	export let visibleDeviceIdsArray: number[] = []; // Use two-way binding in parent: bind:visibleDeviceIdsArray

	import { createEventDispatcher } from 'svelte';
	const dispatch = createEventDispatcher();

	function selectAllDevices() {
		visibleDeviceIdsArray = [...allDeviceIdsList];
	}

	function deselectAllDevices() {
		visibleDeviceIdsArray = [];
	}

	function closePanel() {
		dispatch('close');
	}
</script>

<div class="side-panel device-panel">
	<button class="close-button" on:click={closePanel} title="Close Devices">×</button>
	<h3>Devices</h3>
	<div class="panel-controls device-controls">
		 <button on:click={selectAllDevices}>All</button>
		 <button on:click={deselectAllDevices}>None</button>
	</div>
	<div class="panel-list device-list">
		{#each allDeviceIdsList as deviceId (deviceId)}
			<label>
				<input type="checkbox" bind:group={visibleDeviceIdsArray} value={deviceId}/>
				Device {deviceId}
			</label>
		{/each}
	</div>
	<p>Visible: {visibleDeviceIdsArray.length} / {allDeviceIdsList.length}</p>
</div>

<style>
	/* Device Panel Specific Styles */
	.device-panel {
		top: 10px;
		left: 10px;
		width: 200px;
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
		min-height: 100px; /* Ensure it has some minimum height */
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
</style> 