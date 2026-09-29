/**
 * Per-user UI preferences — the km_users.prefs jsonb blob. Traccar keeps the
 * equivalent in the user's attributes (ui.devicePrimary / ui.deviceSecondary),
 * set from its Preferences page; this is the same idea in one column.
 *
 * Shared server/client on purpose: the write API validates against this
 * registry and /settings/preferences renders its options from it, so a new
 * preference is one entry here plus its consumer.
 */

import { parseDeviceRefKey } from '$lib/deviceRef';

/**
 * The field shown on the SECOND line of a map sidebar device row, before the
 * status. Values are Traccar device fields (the /api/devices payload) — the
 * device-detail endpoint passes them through verbatim.
 */
export const DEVICE_SECONDARY_FIELDS = [
	{ value: 'none', label: 'None — status only' },
	{ value: 'uniqueId', label: 'Identifier' },
	{ value: 'phone', label: 'Phone' },
	{ value: 'model', label: 'Model' },
	{ value: 'contact', label: 'Contact' },
	{ value: 'category', label: 'Category' }
] as const;

export type DeviceSecondaryField = (typeof DEVICE_SECONDARY_FIELDS)[number]['value'];

export interface UserPrefs {
	deviceSecondary: DeviceSecondaryField;
	/** Whether the numeric charge (percent, or volts on a vehicle) sits under the battery icon. */
	deviceBatteryText: boolean;
	/** Hide devices disabled in Traccar from the map sidebar and the live layer. */
	hideDisabledDevices: boolean;
	/** deviceRefKey of the device Pulse opens on; null = pick automatically. */
	mainDevice: string | null;
}

export const USER_PREFS_DEFAULTS: UserPrefs = {
	// The identifier is what the sidebar row showed before the row became
	// configurable — as the default it leaves every existing view unchanged.
	deviceSecondary: 'uniqueId',
	deviceBatteryText: true,
	// Hidden by default: a disabled device is administrative noise in
	// the day-to-day view. The pref exists for the moments it is not.
	hideDisabledDevices: true,
	mainDevice: null
};

/** True for a value this build still knows. */
export function isDeviceSecondaryField(v: unknown): v is DeviceSecondaryField {
	return DEVICE_SECONDARY_FIELDS.some((f) => f.value === v);
}

/**
 * One guard per preference — the only statement of what a valid value is.
 * normalizeUserPrefs() repairs a stored blob with it and the write endpoint
 * rejects a bad request with it, so what the API accepts and what a render
 * tolerates cannot drift apart.
 */
export const USER_PREFS_GUARDS: { [K in keyof UserPrefs]: (v: unknown) => v is UserPrefs[K] } = {
	deviceSecondary: isDeviceSecondaryField,
	deviceBatteryText: (v): v is boolean => typeof v === 'boolean',
	hideDisabledDevices: (v): v is boolean => typeof v === 'boolean',
	mainDevice: (v): v is string | null =>
		v === null || (typeof v === 'string' && parseDeviceRefKey(v) !== null)
};

export const USER_PREFS_KEYS = Object.keys(USER_PREFS_GUARDS) as (keyof UserPrefs)[];

/**
 * Prefs blob -> a complete, typed UserPrefs. Unknown keys are dropped and an
 * unknown value falls back to its default, so a blob written by another build
 * can never break a render (the blob is free-form jsonb by design).
 */
export function normalizeUserPrefs(raw: unknown): UserPrefs {
	const o = (raw ?? {}) as Record<string, unknown>;
	const out = { ...USER_PREFS_DEFAULTS };
	for (const k of USER_PREFS_KEYS) {
		if (USER_PREFS_GUARDS[k](o[k])) Object.assign(out, { [k]: o[k] });
	}
	return out;
}
