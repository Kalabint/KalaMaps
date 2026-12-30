/**
 * What the device card and a device's settings page show of a position, by Traccar's
 * StatusCard rule: a chosen key has a row exactly when the position has it as a field
 * or as an attribute. Names and formats are in values.ts.
 *
 * "Speed" and "Parked since" share one place, as only one of them says something.
 * A line that waits for where the device stands is there at once, empty, so that the card
 * does not grow by it when the answer comes.
 * A row the card has shown stays (`held`), with the last value it had.
 */
import { POWER_ATTRS } from '$lib/shared/powerAttrs';
import { STOP_S } from '$lib/shared/trips';
import { KNOTS_TO_KMH } from '$lib/shared/units';
import type { TraccarPosition } from '$lib/stores/shared';
import type { DeviceDetail } from '$lib/types';
import { LIVE_MOVING_KMH } from '$lib/utils/pulseLive';
import { agoSeconds } from '$lib/utils/settingsPage';
import { formatValue, valueKind, valueName, VALUES } from '$lib/utils/values';

export interface CardRow {
	key: string;
	/** The line's identity: the one place of "Speed" and "Parked since" keeps one. */
	slot: string;
	label: string;
	value: string;
	/** Epoch ms of a time value. */
	at?: number;
	/** Its age, short form; apart so the card can reserve its width. */
	age?: string;
}

export type CardPosition = Pick<TraccarPosition, 'attributes'> & Partial<TraccarPosition>;

/** What a row is built from. */
export interface CardSource {
	position?: CardPosition;
	/** The device's merged detail (deviceInfo). */
	info?: DeviceDetail | null;
	/** What /parked says: epoch ms of the arrival, null for none; unset while the answer is out. */
	parked?: number | null;
	/** Epoch ms of the newest fix with satellites, asked for while the live one has none. */
	satAt?: number | null;
	/** Date.now(), as an argument so a clock tick re-renders the relative times. */
	now: number;
	/** The device's note, kept with the device and not sent by it. */
	note?: string | null;
	/** IANA zone for the absolute times; the browser's own when unset. */
	timeZone?: string;
}

/** Position fields that say nothing to a reader. */
const NOT_VALUES = new Set([
	'id',
	'deviceId',
	'serverId',
	'attributes',
	'fixes',
	'outdated',
	'geofenceIds',
	// this app's own mark of a stored place (relayDb)
	'stored'
]);

/** Every value of a position, field before attribute as Traccar reads them. */
export function fieldsOf(position: CardPosition | undefined): Map<string, unknown> {
	const out = new Map<string, unknown>();
	const add = ([key, v]: [string, unknown]) => {
		if (v !== null && v !== undefined && v !== '') out.set(key, v);
	};
	Object.entries(position?.attributes ?? {}).forEach(add);
	Object.entries(position ?? {})
		.filter(([key]) => !NOT_VALUES.has(key))
		.forEach(add);
	return out;
}

/** A fix at speed, fresh enough to say so: a tracker may fall silent at speed. */
function underWay(has: Map<string, unknown>, now: number): boolean {
	const kn = has.get('speed');
	const at = Date.parse(String(has.get('fixTime')));
	return (
		typeof kn === 'number' && kn * KNOTS_TO_KMH >= LIVE_MOVING_KMH && now - at <= STOP_S * 1000
	);
}

export interface Reading {
	value: string;
	at?: number;
}

function reading(key: string, v: unknown, s: CardSource): Reading | null {
	const value = formatValue(key, v, s.timeZone);
	if (value === null) return null;
	const at = valueKind(key) === 'time' ? new Date(v as string | number).getTime() : NaN;
	return isNaN(at) ? { value } : { value, at };
}

/** The value of `key`, or null when there is nothing to say. */
export function readValue(key: string, has: Map<string, unknown>, s: CardSource): Reading | null {
	switch (key) {
		case 'note':
			if (s.note) return { value: s.note };
			break;
		case 'parkedSince':
			return underWay(has, s.now) ? null : reading(key, s.parked, s);
		case 'status': {
			// The word alone: since when stands in "Last update".
			const status = s.info?.status ?? 'unknown';
			return { value: status.charAt(0).toUpperCase() + status.slice(1) };
		}
		case 'lastUpdate':
			return reading(key, s.info?.lastUpdate, s);
		case 'fixTime':
			// Without satellites the tracker stamps a new time on a held position.
			if (has.has(key) && has.get('sat') === 0)
				return s.satAt == null ? { value: 'No satellites' } : reading(key, s.satAt, s);
	}
	return reading(key, has.get(key), s);
}

const line = (key: string, r: Reading | null): Omit<CardRow, 'slot'> | null =>
	r && { key, label: valueName(key), ...r };

/** "Parked since" alone: a standing device has the line before the answer is in. */
function parkedOnly(has: Map<string, unknown>, s: CardSource): Omit<CardRow, 'slot'> | null {
	const since = line('parkedSince', readValue('parkedSince', has, s));
	if (since) return since;
	return s.parked === undefined && !underWay(has, s.now)
		? line('parkedSince', { value: '' })
		: null;
}

/** The one place of "Speed" and "Parked since": driving says the speed, standing since when. */
function speedOrParked(has: Map<string, unknown>, s: CardSource): Omit<CardRow, 'slot'> | null {
	const speed = line('speed', readValue('speed', has, s));
	if (speed && underWay(has, s.now)) return speed;
	const since = line('parkedSince', readValue('parkedSince', has, s));
	if (since || speed) return since ?? speed;
	// Without a live position the line waits for the answer, empty.
	return !s.position && s.parked === undefined ? line('parkedSince', { value: '' }) : null;
}

/** `keys` (parsePositionItems) -> the rows to draw, in that order. */
export function buildCardRows(
	keys: readonly string[],
	s: CardSource,
	held: ReadonlyMap<string, CardRow> = new Map()
): CardRow[] {
	const has = fieldsOf(s.position);
	// A fix without a power reading leaves the last one the device sent.
	for (const [attr, field] of POWER_ATTRS)
		if (!has.has(attr) && s.info?.[field] != null) has.set(attr, s.info[field]);
	const shared = keys.includes('speed') && keys.includes('parkedSince');
	const rows = new Map<string, CardRow>();
	for (const key of keys) {
		const two = shared && (key === 'speed' || key === 'parkedSince');
		const slot = two ? 'speed' : key;
		if (rows.has(slot)) continue;
		const own = two
			? speedOrParked(has, s)
			: key === 'parkedSince'
				? parkedOnly(has, s)
				: line(key, readValue(key, has, s));
		const row = own ?? held.get(slot);
		if (!row) continue;
		const age = row.at === undefined ? undefined : agoSeconds((s.now - row.at) / 1000);
		rows.set(slot, { ...row, slot, ...(age !== undefined && { age }) });
	}
	return [...rows.values()];
}

/** Per key, the newest value a device has sent and the time of its fix. */
export type Known = Record<string, { value: unknown; at: number }>;

/** `known` with what these fixes add: a tracker does not send every attribute in every fix. */
export function mergeKnown(known: Known, fixes: readonly CardPosition[]): Known {
	const out = { ...known };
	for (const fix of fixes) {
		const at = Date.parse(fix.fixTime ?? '');
		if (isNaN(at)) continue;
		for (const [key, value] of fieldsOf(fix))
			if (!Object.hasOwn(out, key) || at >= out[key].at) out[key] = { value, at };
	}
	return out;
}

/** Listed for every device, as this app works them out itself. */
export const OWN_KEYS = ['parkedSince', 'status', 'lastUpdate'];

/**
 * The order of a device's list of values: the chosen ones as chosen, the known names in the
 * table's order, raw keys by name (io9 before io36), then what is chosen (here or in `also`)
 * and not sent.
 */
export function valueOrder(
	chosen: readonly string[],
	sent: ReadonlySet<string>,
	also: readonly string[] = []
): string[] {
	const has = (k: string) => sent.has(k) || OWN_KEYS.includes(k);
	const known = Object.keys(VALUES);
	const raw = [...sent]
		.filter((k) => !known.includes(k))
		.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
	return [
		...new Set([
			...chosen.filter(has),
			...known.filter(has),
			...raw,
			...chosen,
			...also.filter((k) => !has(k))
		])
	];
}

/** Switched off, a key leaves; switched on, it goes to the end. */
export function togglePositionItem(chosen: readonly string[], key: string): string[] {
	return chosen.includes(key) ? chosen.filter((k) => k !== key) : [...chosen, key];
}
