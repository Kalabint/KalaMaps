<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { selectedDevices, selectedDeviceKeys } from '$lib/stores/devices';
	import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';
	import { followDevice } from '$lib/stores/shared';

	export let devices: Array<{
		serverId: string;
		id?: number;
		deviceId?: number;
		name?: string;
		uniqueId?: string;
	}> = [];
	export let visible: boolean = false;

	const dispatch = createEventDispatcher();

	const getDeviceId = (d: { deviceId?: number; id?: number }): number =>
		(d.deviceId ?? d.id) as number;
	const getDeviceRef = (d: { serverId: string; deviceId?: number; id?: number }): DeviceRef => ({
		serverId: d.serverId,
		deviceId: getDeviceId(d)
	});

	function followDeviceHandler(deviceId: number) {
		followDevice.set(deviceId);
		dispatch('switchToDevicePanel');
	}
</script>

{#if visible && devices.length > 0}
	<div class="search-popup">
		<div class="search-results">
			<div class="search-header">Search Results ({devices.length})</div>
			{#each devices as device, i (device.uniqueId ?? i)}
				{@const deviceId = getDeviceId(device)}
				{@const selected = $selectedDeviceKeys.has(deviceRefKey(getDeviceRef(device)))}
				<div
					class="search-result-item"
					class:selected
					role="button"
					tabindex="0"
					on:click={() => followDeviceHandler(deviceId)}
					on:keydown={(e) =>
						e.key === 'Enter' || e.key === ' ' ? followDeviceHandler(deviceId) : null}
				>
					<div class="device-info">
						<input
							type="checkbox"
							checked={selected}
							on:change={() => selectedDevices.toggle(getDeviceRef(device))}
							on:click|stopPropagation
						/>
						<span class="device-name">{device.name ?? `Device ${deviceId}`}</span>
					</div>
					<div class="device-meta">{device.uniqueId ?? `ID: ${deviceId}`}</div>
				</div>
			{/each}
		</div>
	</div>
{/if}

<style>
	.search-popup {
		position: absolute;
		top: 56px;
		left: 16px;
		right: 16px;
		background-color: #2a2a2a;
		border-radius: 4px;
		box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
		z-index: 1000;
		max-height: 300px;
		overflow-y: auto;
	}

	.search-results {
		padding: 8px 0;
	}

	.search-header {
		padding: 8px 16px;
		font-size: 12px;
		color: #999;
		border-bottom: 1px solid #444;
	}

	.search-result-item {
		padding: 12px 16px;
		cursor: pointer;
		border-bottom: 1px solid #333;
		transition: background-color 0.2s;
	}

	.search-result-item:last-child {
		border-bottom: none;
	}

	.search-result-item:hover {
		background-color: rgba(255, 255, 255, 0.1);
	}

	.search-result-item.selected {
		background-color: #3a3a3a;
	}

	.device-info {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.device-name {
		color: #fff;
		font-size: 14px;
		font-weight: 500;
	}

	.device-meta {
		color: #999;
		font-size: 12px;
		margin-top: 4px;
		margin-left: 24px;
	}

	.search-popup {
		scrollbar-width: thin;
		scrollbar-color: #c1c1c1 transparent;
	}

	.search-popup::-webkit-scrollbar {
		width: 6px;
	}

	.search-popup::-webkit-scrollbar-track {
		background: transparent;
	}

	.search-popup::-webkit-scrollbar-thumb {
		background-color: #c1c1c1;
		border-radius: 3px;
	}
</style>
