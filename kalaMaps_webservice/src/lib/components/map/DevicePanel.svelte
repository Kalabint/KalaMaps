<script lang="ts">
	console.log('[DevicePanel] Script executing');
	import { get } from 'svelte/store'; 
	import { createEventDispatcher } from 'svelte';
	// Import stores
	import { followDevice } from '$lib/stores/shared'; 
	// Custom checkbox handler
	const toggleCheckbox = (deviceId: number, checked: boolean) => {
		dispatch('toggleDevice', { deviceId, checked });
	};
	// --- Skeleton Imports ---
	import { Switch } from '@skeletonlabs/skeleton-svelte';

	// Props
	export let devices: { deviceId?: number; id?: number; name?: string; disabled?: boolean }[] = [];
	// Helper to get a consistent numeric ID regardless of field name
	const getDeviceId = (d: { deviceId?: number; id?: number }): number => (d.deviceId ?? d.id) as number; 
	// Use shared selectedDeviceIDs store directly
import { selectedDeviceIDs } from '$lib/stores/devices';

	// Updated dispatcher type
	const dispatch = createEventDispatcher<{close: void, setAll: void, setNone: void, toggleDevice: {deviceId: number, checked: boolean}}>();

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


	function toggleFollow(deviceId: number) {
		followDevice.set(currentFollowedDeviceId === deviceId ? null : deviceId);
	}
</script>

<div class="device-panel w-full h-full flex flex-col bg-white dark:bg-neutral-800 transition-all duration-300 ease-in-out">
	<div class="device-controls flex justify-between items-center px-4 py-2 border-b border-neutral-200 dark:border-neutral-700">
		<button 
      class="text-xs font-medium text-primary-600 hover:text-primary-800 dark:text-primary-400 dark:hover:text-primary-200"
      on:click={selectAllDevices} 
      disabled={devices.length === 0}
    >
			Select All
		</button>
		<button 
      class="text-xs font-medium text-neutral-600 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
      on:click={deselectAllDevices} 
      disabled={devices.length === 0}
    >
			Clear All
		</button>
	</div>
	<ul class="device-list-container flex-1 overflow-y-auto transition-all duration-300 ease-in-out">
		{#each devices as device, i (getDeviceId(device) ?? i)}
			<li class="device-item group border-b-2 border-red-500">
				<div class="flex items-center w-full p-0 hover:bg-neutral-50 dark:hover:bg-neutral-800/50 transition-colors">
					<div
						class="flex items-center w-full h-16 px-4 cursor-pointer transition-colors {currentFollowedDeviceId === getDeviceId(device) ? 'bg-primary-50 dark:bg-primary-900/30' : ''}"
						on:click|stopPropagation={() => toggleFollow(getDeviceId(device))}
					>
						<div class="flex items-center flex-1 h-full" on:click|stopPropagation={(e) => e.stopPropagation()}>
							<input
								type="checkbox"
								class="form-checkbox h-6 w-6 text-primary-600 rounded border-neutral-300 focus:ring-primary-500"
								checked={$selectedDeviceIDs.includes(getDeviceId(device))}
								on:change={() => toggleCheckbox(getDeviceId(device), !$selectedDeviceIDs.includes(getDeviceId(device)))}
								disabled={device.disabled}
							/>

							<div class="ml-4 flex flex-1 flex-col justify-center">
								<div class="flex items-center gap-2">
									<span class="text-lg font-medium text-neutral-800 dark:text-neutral-200 truncate">
										{device.name ?? `Device ${getDeviceId(device)}`}
									</span>
									<span class="text-sm text-neutral-500">
										{#if device.disabled}
											<span class="text-xs text-neutral-500 italic">(disabled)</span>
										{/if}
										{#if currentFollowedDeviceId === getDeviceId(device)}
											<span class="ml-2 text-xs bg-primary-100 text-primary-800 dark:bg-primary-900 dark:text-primary-200 px-2 py-0.5 rounded-full">
												Following
											</span>
										{/if}
									</span>
								</div>
							</div>
						</div>
					</div>
				</div>
			</li>
		{:else}
			<li class="no-items-li p-2 text-center text-neutral-500 italic">
				<p class="no-items">No devices available.</p>
			</li>
		{/each}
	</ul>
</div>

<style>
	/* Device panel styles */
	.device-panel {
		display: flex;
		flex-direction: column;
		height: 100%;
		overflow: hidden;
	}

	.device-controls {
		flex-shrink: 0;
		border-bottom: 1px solid var(--border-color);
	}
	
	.device-list-container {
		flex: 1;
		overflow-y: auto;
    padding: 0;
    margin: 0;
    width: 100%;
    
		/* Custom scrollbar */
		scrollbar-width: thin;
		scrollbar-color: #c1c1c1 transparent;
		
		&::-webkit-scrollbar {
			width: 6px;
		}
		
		&::-webkit-scrollbar-track {
			background: transparent;
		}
		
		&::-webkit-scrollbar-thumb {
			background-color: #c1c1c1;
			border-radius: 3px;
		}
	}

	.device-item {
		border-bottom: 1px solid var(--border-color);
		list-style-type: none; /* Remove the bullet point */
		margin-left: 0; /* Remove any default left margin */
		padding-left: 0; /* Remove any default left padding */
	}

	.device-item:last-child {
		border-bottom: none;
	}

	/* Style the checkbox */
	input[type="checkbox"] {
		border-color: #d1d5db;
		border-width: 1px;
		border-radius: 0.25rem;
		height: 1rem;
		width: 1rem;
	}

	input[type="checkbox"]:checked {
		background-color: #2563eb;
		border-color: #2563eb;
	}

	input[type="checkbox"]:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	
	.follow-button {
		background: none;
		border: none;
		cursor: pointer;
		font-size: 1.2em;
		padding: 4px 8px;
		border-radius: 4px;
		transition: background-color 0.2s;
	}

	.follow-button:hover {
		background-color: rgba(0, 0, 0, 0.1);
	}

	.follow-button.active {
		color: #3b82f6; /* blue-500 */
	}

	/* Toggle button styles */
	.device-open-button {
		position: absolute;
		top: 10px;
		left: 10px;
		z-index: 10;
		padding: 8px 12px;
		background: rgba(255, 255, 255, 0.9);
		border: 1px solid #ccc;
		border-radius: 4px;
		cursor: pointer;
		font-size: 14px;
	}

	.device-open-button:hover {
		background: rgba(255, 255, 255, 1);
	}

	/* Base open button styles */
	.open-button {
		position: absolute;
		top: 10px;
		z-index: 10;
		padding: 8px 12px;
		background: rgba(255, 255, 255, 0.9);
		border: 1px solid #ccc;
		border-radius: 4px;
		cursor: pointer;
		font-size: 14px;
	}

	.open-button:hover {
		background: rgba(255, 255, 255, 1);
	}
	
	/* Add custom scrollbar styling if desired */
	.device-list {
		list-style-type: none;
	}
	.device-list::-webkit-scrollbar {
        width: 6px;
        height: 6px;
    }
    .device-list::-webkit-scrollbar-track {
        background: rgba(0, 0, 0, 0.05);
        border-radius: 3px;
    }
    .device-list::-webkit-scrollbar-thumb {
        background-color: rgba(0, 0, 0, 0.2);
        border-radius: 3px;
        transition: background-color 0.2s;
    }
    .device-list::-webkit-scrollbar-thumb:hover {
        background-color: rgba(0, 0, 0, 0.3);
    }
</style>