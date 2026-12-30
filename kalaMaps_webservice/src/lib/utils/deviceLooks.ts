/**
 * How one user sees a device (the `deviceLooks` preference, userPrefs.ts): the
 * icons to choose from, the change of one entry, and which devices are ticked as
 * the map opens. The colour is deviceColor.ts'.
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

/** Every icon a marker can carry, the common ones first. */
export const DEVICE_ICONS: readonly string[] = [
	...new Set([
		'airport_shuttle',
		'directions_car',
		'local_shipping',
		'two_wheeler',
		'directions_bike',
		'person',
		'pets',
		'directions_boat',
		...Object.values(CATEGORY_ICONS),
		DEFAULT_ICON
	])
];

export const categoryIcon = (category: string | null | undefined): string =>
	CATEGORY_ICONS[category ?? ''] ?? DEFAULT_ICON;

export interface DeviceLook {
	/** A slot of deviceColor's swatches; absent = the automatic colour. */
	color?: number;
	/** One of DEVICE_ICONS; absent = the category's. */
	icon?: string;
	/** false = not ticked as the map opens; absent = ticked. */
	atStart?: false;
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
