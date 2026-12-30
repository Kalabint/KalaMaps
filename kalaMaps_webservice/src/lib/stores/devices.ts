import { writable, derived, get } from 'svelte/store';
import { deviceRefKey, parseDeviceRefKey, type DeviceRef } from '$lib/deviceRef';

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
 * deviceRefKeys a later device list has dropped while this tab is up: deleted or
 * withdrawn (live/deviceList.ts keeps it). Nothing is asked for them.
 */
export const goneDevices = writable<ReadonlySet<string>>(new Set());
const stillThere = (r: DeviceRef) => !get(goneDevices).has(deviceRefKey(r));

/**
 * The map selection, as (serverId, deviceId) refs. This store is the single owner
 * of selection mutation — callers pass refs to setAll/clear/toggle and never
 * hand-roll array math or key strings. Hot paths (the deck.gl per-feature filter)
 * read the derived `selectedDeviceKeys` set instead of scanning the array.
 */
function createSelection() {
	const store = writable<DeviceRef[]>([]);
	const { subscribe, set, update } = store;
	// Nothing persists this store, so every page load starts empty and the track
	// tiles get no device_ids. The first map surface to mount fills it; a later
	// one leaves a selection the user cleared alone.
	let seeded = false;
	return {
		subscribe,
		/** `listed`: there are devices, so that an empty `refs` is the user's choice. */
		seedOnce: (refs: DeviceRef[], listed = refs.length > 0) => {
			if (seeded || !listed) return;
			seeded = true;
			set(refs.filter(stillThere));
		},
		setAll: (refs: DeviceRef[]) => set(refs.filter(stillThere)),
		/** Takes the gone devices out; a selection emptied by this stays empty. */
		dropGone: () => {
			const sel = get(store);
			const kept = sel.filter(stillThere);
			if (kept.length === sel.length) return;
			seeded = true;
			set(kept);
		},
		clear: () => set([]),
		toggle: (ref: DeviceRef, on?: boolean) =>
			update((sel) => {
				const present = sel.some((r) => sameRef(r, ref));
				const want = on ?? !present;
				if (want === present || (want && !stillThere(ref))) return sel;
				return want ? [...sel, ref] : sel.filter((r) => !sameRef(r, ref));
			})
	};
}

export const selectedDevices = createSelection();

/**
 * Selects the first of `keys` (deviceRefKey tokens, in order of priority) that
 * names one of `devices`, and returns the restore of the selection it replaced.
 * None of them does: the selection is left as it is and the restore does nothing.
 */
export function selectStartDevice(
	keys: (string | null | undefined)[],
	devices: DeviceRef[]
): () => void {
	const ref = keys
		.map((k) => (k ? parseDeviceRefKey(k) : null))
		.find((r) => r && devices.some((d) => sameRef(d, r)));
	if (!ref) return () => {};
	const before = get(selectedDevices);
	selectedDevices.setAll([ref]);
	return () => selectedDevices.setAll(before);
}

/** Composite-key set for O(1) membership on hot paths (the deck.gl filter). */
export const selectedDeviceKeys = derived(
	selectedDevices,
	($sel) => new Set($sel.map(deviceRefKey))
);
