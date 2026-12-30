/**
 * How one user sees a device (the `deviceLooks` preference, userPrefs.ts): the change of
 * one entry and which devices are ticked as the map opens. The colour is deviceColor.ts';
 * the icon is the device's category's, one for all.
 */
import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';

/** Traccar's category -> icon (mapIcons, mapIconKey), as Material Icons ligatures. */
export const CATEGORY_ICONS: Record<string, string> = {
	animal: 'pets',
	bicycle: 'directions_bike',
	boat: 'sailing',
	bus: 'directions_bus',
	trolleybus: 'directions_bus',
	car: 'directions_car',
	offroad: 'directions_car',
	pickup: 'directions_car',
	camper: 'rv_hookup',
	crane: 'precision_manufacturing',
	helicopter: 'flight',
	motorcycle: 'two_wheeler',
	person: 'person',
	plane: 'flight',
	scooter: 'moped',
	ship: 'directions_boat',
	tractor: 'agriculture',
	trailer: 'rv_hookup',
	train: 'train',
	tram: 'tram',
	truck: 'local_shipping',
	van: 'airport_shuttle'
};
export const DEFAULT_ICON = 'location_on';

export const categoryIcon = (category: string | null | undefined): string =>
	CATEGORY_ICONS[category ?? ''] ?? DEFAULT_ICON;

export interface DeviceLook {
	/** A slot of deviceColor's swatches; absent = the automatic colour. */
	color?: number;
	/** "Tracks on Map": false = not ticked as Map or Places opens; absent = ticked. */
	atStart?: false;
	/** true = off this user's map and device lists (shownDevices); absent = shown. */
	hidden?: true;
	/** The device's own card rows, as the `positionItems` preference; absent = that one. */
	positionItems?: string;
}

export type DeviceLooks = Record<string, DeviceLook>;

/** `looks` with one device's entry changed. A default is not stored, nor an empty entry. */
export function withLook(
	looks: DeviceLooks,
	key: string,
	change: Partial<DeviceLook>
): DeviceLooks {
	const entry = Object.fromEntries(
		Object.entries({ ...looks[key], ...change }).filter(([, v]) => v !== undefined)
	) as DeviceLook;
	const next = { ...looks, [key]: entry };
	if (Object.keys(entry).length === 0) delete next[key];
	return next;
}

/**
 * The one place that decides what a user's "Hide this device" leaves out: the list the
 * pages are given. `hidden` is the mark /api/devices puts on a session's list; a device
 * the address names (`device=`) stays, so that a link to it works.
 */
export function shownDevices<T extends { serverId: string; id: number; hidden?: true }>(
	devices: readonly T[],
	named: string | null
): T[] {
	return devices.filter(
		(d) => !d.hidden || deviceRefKey({ serverId: d.serverId, deviceId: d.id }) === named
	);
}

/** The devices a user has hidden, by deviceRefKey. */
export const hiddenKeys = (looks: DeviceLooks): string[] =>
	Object.keys(looks).filter((k) => looks[k].hidden);

/**
 * The devices ticked as a map opens without a selection: those with data to draw,
 * less the ones switched off for that, plus any the address names.
 */
export function startSelection(
	devices: readonly { serverId: string; deviceId?: number; id?: number; disabled?: boolean }[],
	looks: DeviceLooks,
	named: string | null
): DeviceRef[] {
	return devices
		.map((d) => ({
			ref: { serverId: d.serverId, deviceId: (d.deviceId ?? d.id)! },
			disabled: d.disabled
		}))
		.filter(({ ref, disabled }) => {
			const key = deviceRefKey(ref);
			return !disabled && (looks[key]?.atStart !== false || key === named);
		})
		.map(({ ref }) => ref);
}
