<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { followDevice } from '$lib/stores/shared';
	import { selectedDeviceIDs } from '$lib/stores/devices';

	// Props
	export let devices: {
		deviceId?: number;
		id?: number;
		name?: string;
		uniqueId?: string;
		disabled?: boolean;
	}[] = [];

	const getDeviceId = (d: { deviceId?: number; id?: number }): number => (d.deviceId ?? d.id) as number;

	const dispatch = createEventDispatcher<{
		close: void;
		setAll: void;
		setNone: void;
		toggleDevice: { deviceId: number; checked: boolean };
	}>();

	let currentFollowedDeviceId: number | null = null;
	followDevice.subscribe((value) => {
		currentFollowedDeviceId = value;
	});

	const toggleCheckbox = (deviceId: number, checked: boolean) => {
		dispatch('toggleDevice', { deviceId, checked });
	};

	function selectAllDevices() {
		dispatch('setAll');
	}

	function deselectAllDevices() {
		dispatch('setNone');
	}

	function toggleFollow(deviceId: number) {
		followDevice.set(currentFollowedDeviceId === deviceId ? null : deviceId);
	}
</script>

<div class="device-panel w-full h-full flex flex-col bg-white dark:bg-neutral-800 shadow-sm">
	<div class="relative">
		<div class="absolute left-0 right-0 top-0 h-px bg-gradient-to-r from-transparent via-[#374151] to-transparent"></div>
		<div class="device-controls grid grid-cols-2 relative bg-[#1e1e1e] border-b border-[#2a2a2a]">
			<button
				class="w-full py-2 px-4 text-sm font-medium text-white bg-transparent hover:bg-[#3a3a3a] disabled:opacity-50 disabled:cursor-not-allowed relative"
				on:click={selectAllDevices}
				disabled={devices.length === 0}
			>
				Select All
			</button>
			<div class="absolute left-1/2 top-0 bottom-0 w-px bg-[#374151]"></div>
			<button
				class="w-full py-2 px-4 text-sm font-medium text-white bg-transparent hover:bg-[#3a3a3a] disabled:opacity-50 disabled:cursor-not-allowed"
				on:click={deselectAllDevices}
				disabled={devices.length === 0}
			>
				Clear All
			</button>
		</div>
	</div>
	<div class="device-list-container flex-1 overflow-y-auto">
		{#each devices as device, i (getDeviceId(device) ?? i)}
			{@const deviceId = getDeviceId(device)}
			<div
				class="device-item group cursor-pointer"
				class:selected={$selectedDeviceIDs.includes(deviceId)}
				class:followed={currentFollowedDeviceId === deviceId}
				on:click={() => toggleFollow(deviceId)}
			>
				<div class="px-3 py-2">
					<div class="flex items-center">
						<input
							type="checkbox"
							class="form-checkbox h-5 w-5 text-primary-600 rounded border-neutral-300 focus:ring-primary-500"
							checked={$selectedDeviceIDs.includes(deviceId)}
							on:change={() => toggleCheckbox(deviceId, !$selectedDeviceIDs.includes(deviceId))}
							on:click|stopPropagation
							disabled={device.disabled}
						/>
						<span class="device-name ml-3 text-sm font-medium text-neutral-900 dark:text-white truncate">
							{device.name ?? `Device ${deviceId}`}
						</span>
					</div>
					<div class="device-meta mt-1 ml-8 text-xs text-neutral-500 dark:text-neutral-400">
						{device.uniqueId ?? `ID: ${deviceId}`}
					</div>
				</div>
				<div class="divider h-px bg-neutral-200 dark:bg-neutral-700"></div>
			</div>
		{:else}
			<div class="p-4 text-center text-neutral-500 italic">
				No devices available.
			</div>
		{/each}
	</div>
</div>

<style>
	.device-item.selected {
		background-color: #000000; /* bg-gray-100 */
	}

	:global(.dark) .device-item.selected {
		background-color: #1e1e1e; /* dark:bg-gray-700 */
	}

	.device-item.followed {
		background-color: #4b4b4b; /* darker grey */
	}

	:global(.dark) .device-item.followed {
		background-color: #4b4b4b;
	}

	.device-list-container {
		scrollbar-width: thin;
		scrollbar-color: #c1c1c1 transparent;
	}

	.device-list-container::-webkit-scrollbar {
		width: 6px;
	}

	.device-list-container::-webkit-scrollbar-track {
		background: transparent;
	}

	.device-list-container::-webkit-scrollbar-thumb {
		background-color: #c1c1c1;
		border-radius: 3px;
	}

	/* Base text colours for dark row background */
	.device-name {
		color: #f5f5f5; /* near white */
	}

	.device-meta {
		color: #d1d5db; /* light grey */
	}

	/* Adjust colours when a name is followed (darker background) */
	.device-item.followed .device-name {
		color: #ffffff;
	}

	.device-item.followed .device-meta {
		color: #e5e7eb;
	}

	/* Text color overrides for selected dark background */
	.device-item.selected .device-name {
		color: #f9fafb; /* neutral-100 */
	}

	.device-item.selected .device-meta {
		color: #d1d5db; /* neutral-300 */
	}

	.device-controls button[disabled] {
		color: #9ca3af; /* neutral-400 */
	}

	/* Button container */
	.device-controls {
		position: relative;
		background-color: #1e1e1e;
		border-bottom: 1px solid #2a2a2a;
	}

	.device-controls > button:first-child {
		border-top-right-radius: 0;
		border-bottom-right-radius: 0;
	}

	.device-controls > button:last-child {
		border-top-left-radius: 0;
		border-bottom-left-radius: 0;
	}

	
</style>