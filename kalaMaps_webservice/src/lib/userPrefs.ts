/**
 * Per-user UI preferences — the km_users.prefs jsonb blob. Traccar keeps the
 * equivalent in the user's attributes (ui.devicePrimary / ui.deviceSecondary),
 * set from its Preferences page; this is the same idea in one column.
 *
 * Shared server/client on purpose: the write API validates against this
 * registry and /settings/preferences renders its options from it, so a new
 * preference is one entry here plus its consumer.
 */

import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
import { SWATCH_COUNT } from '$lib/utils/deviceColor';
import { DEVICE_ICONS, type DeviceLook, type DeviceLooks } from '$lib/utils/deviceLooks';
import { isSpeedMarks } from '$lib/shared/speedMarks';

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

/** The interface's colour mode; `auto` follows the system's prefers-color-scheme. */
export const THEMES = [
	{ value: 'dark', label: 'Dark' },
	{ value: 'auto', label: 'Auto (follows the system)' },
	{ value: 'bright', label: 'Bright' }
] as const;

export type Theme = (typeof THEMES)[number]['value'];

/** The base map's mode; `app` follows the interface's. */
export const MAP_LOOKS = [
	{ value: 'app', label: 'Like the app' },
	{ value: 'bright', label: 'Bright' },
	{ value: 'dark', label: 'Dark' }
] as const;

export type MapLook = (typeof MAP_LOOKS)[number]['value'];

export interface UserPrefs {
	/** Written by the server as `<html data-theme>` (hooks.server.ts). */
	theme: Theme;
	/** Written by the server as `<html data-map>`, beside data-theme. */
	mapLook: MapLook;
	deviceSecondary: DeviceSecondaryField;
	/** Whether the numeric charge (percent, or volts on a vehicle) sits under the battery icon. */
	deviceBatteryText: boolean;
	/** Hide devices disabled in Traccar from the map sidebar and the live layer. */
	hideDisabledDevices: boolean;
	/**
	 * Settings pages: show the internal names (setting keys, tables, job kinds) and the
	 * technical descriptions beside the plain labels.
	 */
	showInternalNames: boolean;
	/**
	 * The rows of the map's device card, comma-separated keys in order: Traccar's
	 * `positionItems` (its Preferences page), same default. A key shows when the
	 * position has it as a field or an attribute (deviceCardRows.ts); see parsePositionItems.
	 */
	positionItems: string;
	/** deviceRefKey of the device Pulse opens on; null = pick automatically. */
	mainDevice: string | null;
	/** By deviceRefKey: the user's own colour, icon, start tick and card rows of a device. */
	deviceLooks: DeviceLooks;
	/** Home map view, copied from the user's Traccar record on OIDC login and on
	 * connection Sync (Traccar wins); null = the KalaMaps-wide map default. */
	mapDefault: MapView | null;
	/** Speeds (km/h) marked in the speed charts; null = the server's, empty = none. */
	speedMarks: number[] | null;
	/**
	 * Ordered entries of the Pulse Device tab, `id` or `id:full` / `id:col`; null = the
	 * default layout (the widgets' own defaultOn, order and width). See docs/design/pulse-widgets.md.
	 */
	pulseWidgets: string[] | null;
}

export interface MapView {
	latitude: number;
	longitude: number;
	/** null = the KalaMaps-wide zoom (Traccar stores 0 when unset). */
	zoom: number | null;
}

function isMapView(v: unknown): v is MapView {
	const o = v as Record<string, unknown> | null;
	return (
		typeof o === 'object' &&
		o !== null &&
		Number.isFinite(o.latitude) &&
		Math.abs(o.latitude as number) <= 90 &&
		Number.isFinite(o.longitude) &&
		Math.abs(o.longitude as number) <= 180 &&
		(o.zoom === null || (Number.isFinite(o.zoom) && (o.zoom as number) > 0))
	);
}

/** Traccar's own default for positionItems, plus this app's parkedSince after the speed. */
export const DEFAULT_POSITION_ITEMS = 'fixTime,address,speed,parkedSince,totalDistance';

/**
 * positionItems -> the keys, in order, trimmed and de-duplicated. Empty (or
 * only separators) falls back to the default, as Traccar's `||` does.
 */
export function parsePositionItems(v: string | null | undefined): string[] {
	const keys = [
		...new Set(
			(v ?? '')
				.split(',')
				.map((k) => k.trim())
				.filter(Boolean)
		)
	];
	return keys.length ? keys : DEFAULT_POSITION_ITEMS.split(',');
}

/** Attribute names are word characters, dots and dashes; the length keeps the blob small and holds every value of a tracker. */
function isPositionItems(v: unknown): v is string {
	return typeof v === 'string' && v.length <= 2000 && /^[\w.\- ,]*$/.test(v);
}

/**
 * The keys the card of a device shows: its own list (deviceLooks), else the
 * common one.
 */
export function deviceCardKeys(
	prefs: Pick<UserPrefs, 'positionItems' | 'deviceLooks'>,
	device: string | null
): string[] {
	const own = device === null ? undefined : prefs.deviceLooks[device]?.positionItems;
	return parsePositionItems(own ?? prefs.positionItems);
}

/** A Pulse widget id: kebab-case, starts with a letter. */
export const PULSE_WIDGET_ID = /^[a-z][a-z0-9-]{0,39}$/;
/** A saved entry: the id alone (the definition's default width) or `id:full` / `id:col`. */
export const PULSE_WIDGET_ENTRY = /^([a-z][a-z0-9-]{0,39})(?::(full|col))?$/;
const PULSE_WIDGETS_MAX = 50;

function isPulseWidgets(v: unknown): v is string[] | null {
	if (v === null) return true;
	if (!Array.isArray(v) || v.length > PULSE_WIDGETS_MAX) return false;
	const ids = new Set<string>();
	for (const x of v) {
		const m = typeof x === 'string' ? PULSE_WIDGET_ENTRY.exec(x) : null;
		if (!m || ids.has(m[1])) return false;
		ids.add(m[1]);
	}
	return true;
}

/** Keeps the blob small; far above any fleet. */
const DEVICE_LOOKS_MAX = 2000;

const LOOK_GUARDS: { [K in keyof DeviceLook]-?: (v: unknown) => boolean } = {
	color: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < SWATCH_COUNT,
	icon: (v) => DEVICE_ICONS.includes(v as string),
	atStart: (v) => v === false,
	// An own list names a key: an empty one would read as the default.
	positionItems: (v) => isPositionItems(v) && /[^, ]/.test(v)
};

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/** What is known of a stored map: unknown devices, fields and values fall away. */
export function parseDeviceLooks(v: unknown): DeviceLooks {
	const out: DeviceLooks = {};
	if (!isObject(v)) return out;
	for (const [key, entry] of Object.entries(v).slice(0, DEVICE_LOOKS_MAX)) {
		const ref = parseDeviceRefKey(key);
		if (!ref || deviceRefKey(ref) !== key || !isObject(entry)) continue;
		const known = Object.entries(LOOK_GUARDS).filter(([f, ok]) => ok(entry[f]));
		if (known.length) out[key] = Object.fromEntries(known.map(([f]) => [f, entry[f]]));
	}
	return out;
}

/** For the write: nothing in it that parseDeviceLooks would drop. */
function isDeviceLooks(v: unknown): v is DeviceLooks {
	if (!isObject(v)) return false;
	const kept = parseDeviceLooks(v);
	return Object.entries(v).every(
		([key, entry]) =>
			isObject(entry) && Object.keys(entry).length === Object.keys(kept[key] ?? {}).length
	);
}

export const USER_PREFS_DEFAULTS: UserPrefs = {
	// Also what a page without a user gets: the look stays until the user chooses.
	theme: 'dark',
	mapLook: 'app',
	// The identifier is what the sidebar row showed before the row became
	// configurable — as the default it leaves every existing view unchanged.
	deviceSecondary: 'uniqueId',
	deviceBatteryText: true,
	// Hidden by default: a disabled device is administrative noise in
	// the day-to-day view. The pref exists for the moments it is not.
	hideDisabledDevices: true,
	showInternalNames: false,
	positionItems: DEFAULT_POSITION_ITEMS,
	mainDevice: null,
	deviceLooks: {},
	mapDefault: null,
	speedMarks: null,
	pulseWidgets: null
};

/** True for a value this build still knows. */
export function isDeviceSecondaryField(v: unknown): v is DeviceSecondaryField {
	return DEVICE_SECONDARY_FIELDS.some((f) => f.value === v);
}

/** True for a value this build still knows. */
export function isMapLook(v: unknown): v is MapLook {
	return MAP_LOOKS.some((m) => m.value === v);
}

/** True for a value this build still knows. */
export function isTheme(v: unknown): v is Theme {
	return THEMES.some((t) => t.value === v);
}

/**
 * One guard per preference — the only statement of what a valid value is.
 * normalizeUserPrefs() repairs a stored blob with it and the write endpoint
 * rejects a bad request with it, so what the API accepts and what a render
 * tolerates cannot drift apart.
 */
export const USER_PREFS_GUARDS: { [K in keyof UserPrefs]: (v: unknown) => v is UserPrefs[K] } = {
	theme: isTheme,
	mapLook: isMapLook,
	deviceSecondary: isDeviceSecondaryField,
	deviceBatteryText: (v): v is boolean => typeof v === 'boolean',
	hideDisabledDevices: (v): v is boolean => typeof v === 'boolean',
	showInternalNames: (v): v is boolean => typeof v === 'boolean',
	positionItems: isPositionItems,
	mainDevice: (v): v is string | null =>
		v === null || (typeof v === 'string' && parseDeviceRefKey(v) !== null),
	deviceLooks: isDeviceLooks,
	mapDefault: (v): v is MapView | null => v === null || isMapView(v),
	speedMarks: (v): v is number[] | null => v === null || isSpeedMarks(v),
	pulseWidgets: isPulseWidgets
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
	// Entry by entry: one unknown value must not cost the other devices theirs.
	out.deviceLooks = parseDeviceLooks(o.deviceLooks);
	return out;
}

/**
 * The prefs a Traccar user record (/api/users) carries, as a patch for
 * setUserPrefs. Traccar wins: its unset location (0,0) clears mapDefault
 * instead of keeping a stale copy. deviceSecondary is copied only when Traccar
 * holds a field this build can show; unset or unknown leaves the km value.
 */
export function prefsFromTraccarUser(u: {
	latitude?: unknown;
	longitude?: unknown;
	zoom?: unknown;
	attributes?: Record<string, unknown>;
}): Partial<UserPrefs> {
	const zoom = Number.isFinite(u.zoom) && (u.zoom as number) > 0 ? u.zoom : null;
	const view = { latitude: u.latitude, longitude: u.longitude, zoom };
	const unset = u.latitude === 0 && u.longitude === 0;
	const patch: Partial<UserPrefs> = { mapDefault: !unset && isMapView(view) ? view : null };
	const secondary = u.attributes?.deviceSecondary;
	if (isDeviceSecondaryField(secondary)) patch.deviceSecondary = secondary;
	return patch;
}
