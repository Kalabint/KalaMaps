<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { followDevice } from '$lib/stores/shared';
	import { selectedDevices, selectedDeviceKeys } from '$lib/stores/devices';
	import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';

	// Props (FrontendDevice: carries serverId + id)
	export let devices: {
		serverId: string;
		deviceId?: number;
		id?: number;
		name?: string;
		uniqueId?: string;
		disabled?: boolean;
	}[] = [];
	// serverId -> display name, for the per-server group headers.
	export let serverNames: Record<string, string> = {};

	const getDeviceId = (d: { deviceId?: number; id?: number }): number =>
		(d.deviceId ?? d.id) as number;
	const getDeviceRef = (d: { serverId: string; deviceId?: number; id?: number }): DeviceRef => ({
		serverId: d.serverId,
		deviceId: getDeviceId(d)
	});

	type Dev = (typeof devices)[number];
	// Devices grouped under their server, each group sorted under its display label.
	$: groups = [...groupByServer(devices).entries()]
		.map(([serverId, devs]) => ({
			serverId,
			label: serverNames[serverId] || serverId,
			devices: devs
		}))
		.sort((a, b) => a.label.localeCompare(b.label));
	function groupByServer(list: Dev[]): Map<string, Dev[]> {
		const m = new Map<string, Dev[]>();
		for (const d of list) m.set(d.serverId, [...(m.get(d.serverId) ?? []), d]);
		return m;
	}

	// Select-all / clear span the whole device list, so they stay dispatched to the
	// parent (which holds the unfiltered list); per-device toggles hit the store directly.
	const dispatch = createEventDispatcher<{
		close: void;
		setAll: void;
		setNone: void;
	}>();

	function selectAllDevices() {
		dispatch('setAll');
	}

	function deselectAllDevices() {
		dispatch('setNone');
	}

	function toggleFollow(deviceId: number) {
		followDevice.set($followDevice === deviceId ? null : deviceId);
	}

	$: currentFollowedDeviceId = $followDevice;
</script>

<div class="device-panel w-full h-full flex flex-col bg-neutral-800 shadow-sm">
	<div class="relative">
		<div
			class="absolute left-0 right-0 top-0 h-px bg-gradient-to-r from-transparent via-[#374151] to-transparent"
		></div>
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
	<div class="device-list-container flex-1 overflow-y-auto pb-14">
		{#each groups as group (group.serverId)}
			<div class="server-header">{group.label}</div>
			{#each group.devices as device, i (device.uniqueId ?? `${group.serverId}:${i}`)}
				{@const deviceId = getDeviceId(device)}
				{@const selected = $selectedDeviceKeys.has(deviceRefKey(getDeviceRef(device)))}
				<button
					type="button"
					class="device-item group w-full text-left p-0 border-0 bg-transparent cursor-pointer"
					class:selected
					class:followed={currentFollowedDeviceId === deviceId}
					on:click={() => toggleFollow(deviceId)}
					on:keydown={(e) => (e.key === 'Enter' || e.key === ' ' ? toggleFollow(deviceId) : null)}
				>
					<div class="px-3 py-2">
						<div class="flex items-center">
							<input
								type="checkbox"
								class="form-checkbox h-5 w-5 text-primary-600 rounded border-neutral-300 focus:ring-primary-500"
								checked={selected}
								on:change={() => selectedDevices.toggle(getDeviceRef(device))}
								on:click|stopPropagation
								disabled={device.disabled}
							/>
							<span class="device-name ml-3 text-sm font-medium text-white truncate">
								{device.name ?? `Device ${deviceId}`}
							</span>
						</div>
						<div class="device-meta mt-1 ml-8 text-xs text-neutral-400">
							{device.uniqueId ?? `ID: ${deviceId}`}
						</div>
					</div>
				</button>
				<div class="divider h-px bg-neutral-700"></div>
			{/each}
		{:else}
			<div class="p-4 text-center text-neutral-500 italic">No devices available.</div>
		{/each}
	</div>
</div>

<style>
	/* Base button styles */
	.device-item {
		position: relative;
		display: block;
		width: 100%;
		text-align: left;
		cursor: pointer;
		padding: 0;
		margin: 0;
		border: none;
		background: none;
	}

	/* Base transition for all states */
	.device-item > div:first-child {
		transition: background-color 0.2s ease;
	}

	/* Unselected state */
	.device-item:not(.selected):not(.followed) > div:first-child {
		background-color: transparent;
	}

	.device-item:not(.selected):not(.followed):hover > div:first-child {
		background-color: rgba(255, 255, 255, 0.1);
	}

	/* Selected items */
	.device-item.selected {
		background-color: #1e1e1e;
	}

	.device-item.selected:hover:not(:disabled) {
		background-color: #3a3a3a !important;
	}

	/* Followed items */
	.device-item.followed {
		background-color: #3a3a3a;
	}

	.device-item.followed:hover:not(:disabled) {
		background-color: #4a4a4a !important;
	}

	.server-header {
		padding: 6px 12px;
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.4px;
		text-transform: uppercase;
		color: #9ca3af;
		background-color: #161616;
		border-bottom: 1px solid #2a2a2a;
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

	/* Base text colours */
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
