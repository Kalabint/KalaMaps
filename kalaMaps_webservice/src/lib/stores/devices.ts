import { writable, derived } from 'svelte/store';
import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';

export interface Device {
	// (serverId, deviceId) is the identity; serverId is optional only for the
	// single-server live feed, which has no server tag (see deviceRef.ts).
	serverId?: string;
	deviceId: number;
	name?: string;
	disabled?: boolean;
}

function createDevicesStore() {
	const { subscribe, set, update } = writable<Device[]>([]);

	return {
		subscribe,
		set: (devices: Device[]) => set(devices),
		add: (device: Device) => update((devices) => [...devices, device]),
		remove: (deviceId: number) =>
			update((devices) => devices.filter((d) => d.deviceId !== deviceId)),
		update: (deviceId: number, updates: Partial<Omit<Device, 'deviceId'>>) =>
			update((devices) => devices.map((d) => (d.deviceId === deviceId ? { ...d, ...updates } : d))),
		reset: () => set([])
	};
}

export const devices = createDevicesStore();

const sameRef = (a: DeviceRef, b: DeviceRef) =>
	a.serverId === b.serverId && a.deviceId === b.deviceId;

/**
 * The map selection, as (serverId, deviceId) refs. This store is the single owner
 * of selection mutation — callers pass refs to setAll/clear/toggle and never
 * hand-roll array math or key strings. Hot paths (the deck.gl per-feature filter)
 * read the derived `selectedDeviceKeys` set instead of scanning the array.
 */
function createSelection() {
	const { subscribe, set, update } = writable<DeviceRef[]>([]);
	// Nothing persists this store, so every page load starts empty and the track
	// tiles get no device_ids. The first map surface to mount fills it; a later
	// one leaves a selection the user cleared alone.
	let seeded = false;
	return {
		subscribe,
		seedOnce: (refs: DeviceRef[]) => {
			if (seeded || refs.length === 0) return;
			seeded = true;
			set(refs);
		},
		setAll: (refs: DeviceRef[]) => set(refs),
		clear: () => set([]),
		toggle: (ref: DeviceRef, on?: boolean) =>
			update((sel) => {
				const present = sel.some((r) => sameRef(r, ref));
				const want = on ?? !present;
				if (want === present) return sel;
				return want ? [...sel, ref] : sel.filter((r) => !sameRef(r, ref));
			})
	};
}

export const selectedDevices = createSelection();

/** Composite-key set for O(1) membership on hot paths (the deck.gl filter). */
export const selectedDeviceKeys = derived(
	selectedDevices,
	($sel) => new Set($sel.map(deviceRefKey))
);
