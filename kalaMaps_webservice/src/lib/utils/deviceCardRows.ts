/**
 * The rows of the map's device card: Traccar's StatusCard rule (a key is shown
 * when the position has it as a field or as an attribute), with the units this
 * app shows everywhere else (km/h from knots, km from metres).
 *
 * A row exists only for a value that exists: a missing reading is left out,
 * never shown as 0. The card must not change height while it is up, so the
 * ALWAYS keys and the rows already shown (`held`) stay, with "–".
 */
import { stamp } from '$lib/utils/dateLabels';
import { STOP_S } from '$lib/shared/trips';
import { KNOTS_TO_KMH } from '$lib/shared/units';
import type { TraccarPosition } from '$lib/stores/shared';
import type { DeviceDetail } from '$lib/types';
import { statusText } from '$lib/utils/deviceStatus';
import { LIVE_MOVING_KMH } from '$lib/utils/pulseLive';
import { agoSeconds } from '$lib/utils/settingsPage';

export interface CardRow {
	key: string;
	label: string;
	value: string;
	/** Relative age of a time value, short form; apart so the card can reserve its width. */
	age?: string;
}

/** What a row is built from: the live position and the device's merged detail (deviceInfo). */
export interface CardSource {
	position?: Pick<TraccarPosition, 'attributes'> & Partial<TraccarPosition>;
	info?: DeviceDetail | null;
	/**
	 * What /parked says: epoch ms of the arrival, 'driving', or null for nothing
	 * known. Unset while the answer is out.
	 */
	parked?: number | 'driving' | null;
	/** Epoch ms of the newest fix with satellites, asked for while the live one has none. */
	satAt?: number | null;
	/** Date.now(), as an argument so a clock tick re-renders the relative times. */
	now: number;
	/** IANA zone for the absolute times; the browser's own when unset. */
	timeZone?: string;
}

type Value = unknown;
const num = (v: Value): number | null => (typeof v === 'number' && isFinite(v) ? v : null);
const text = (v: Value): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const bool = (v: Value): boolean | null => (typeof v === 'boolean' ? v : null);

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
/** 0..360 degrees as "90° E". */
export function compass(deg: number): string {
	const d = ((deg % 360) + 360) % 360;
	return `${Math.round(d)}° ${COMPASS[Math.round(d / 45) % 8]}`;
}

const km = (m: number) => `${(m / 1000).toFixed(1)} km`;

/** What a row shows: the value, and for a time its age. */
type Reading = string | Pick<CardRow, 'value' | 'age'>;

/** "11.12.2026 14:03:09" and "2m ago": local absolute time plus relative age. */
function timeWithAge(iso: string, s: CardSource): Reading | null {
	const t = new Date(iso);
	if (isNaN(t.getTime())) return null;
	const abs = stamp(t, s.timeZone);
	return { value: abs, age: agoSeconds((s.now - t.getTime()) / 1000) };
}

/** A fix at speed, fresh enough to say so: a tracker may fall silent at speed. */
function underWay(f: (k: string) => Value, now: number): boolean {
	const kn = num(f('speed'));
	const at = Date.parse(text(f('fixTime')) ?? '');
	return kn !== null && kn * KNOTS_TO_KMH >= LIVE_MOVING_KMH && now - at <= STOP_S * 1000;
}

/** Keys that depend on an answer, or that a moving device sends only at times. */
const ALWAYS = new Set(['address', 'parkedSince', 'status', 'lastUpdate']);

interface KnownItem {
	label: string;
	/** The value as shown, or null when the device has no such reading. */
	read: (field: (k: string) => Value, s: CardSource) => Reading | null;
}

const KNOWN: Record<string, KnownItem> = {
	fixTime: {
		label: 'Fix time',
		read: (f, s) => {
			// Without satellites the tracker stamps a new time on a held position.
			if (num(f('sat')) === 0)
				return s.satAt == null ? 'No satellites' : timeWithAge(new Date(s.satAt).toISOString(), s);
			const v = text(f('fixTime'));
			return v ? timeWithAge(v, s) : null;
		}
	},
	address: { label: 'Address', read: (f) => text(f('address')) },
	speed: {
		label: 'Speed',
		read: (f) => {
			const kn = num(f('speed'));
			if (kn === null) return null;
			const v = kn * KNOTS_TO_KMH;
			return `${v < 10 ? v.toFixed(1) : Math.round(v)} km/h`;
		}
	},
	parkedSince: {
		label: 'Parked since',
		// The answered place wins over a reported speed: a phone lying still drifts.
		read: (f, s) => {
			if (typeof s.parked === 'number') return timeWithAge(new Date(s.parked).toISOString(), s);
			if (underWay(f, s.now)) return 'driving';
			return s.parked === undefined ? '' : s.parked;
		}
	},
	totalDistance: {
		label: 'Total distance',
		read: (f) => {
			const m = num(f('totalDistance'));
			return m === null ? null : km(m);
		}
	},
	odometer: {
		label: 'Odometer',
		read: (f) => {
			const m = num(f('odometer'));
			return m === null ? null : km(m);
		}
	},
	course: {
		label: 'Course',
		read: (f) => {
			const d = num(f('course'));
			return d === null ? null : compass(d);
		}
	},
	altitude: {
		label: 'Altitude',
		read: (f) => {
			const m = num(f('altitude'));
			return m === null ? null : `${Math.round(m)} m`;
		}
	},
	accuracy: {
		label: 'Accuracy',
		read: (f) => {
			const m = num(f('accuracy'));
			return m === null ? null : `${Math.round(m)} m`;
		}
	},
	batteryLevel: {
		label: 'Battery level',
		read: (f, s) => {
			const p = num(f('batteryLevel')) ?? num(s.info?.battery);
			return p === null ? null : `${Math.round(p)} %`;
		}
	},
	power: {
		label: 'Supply voltage',
		read: (f, s) => {
			const v = num(f('power')) ?? num(s.info?.supplyVolts);
			return v === null ? null : `${v.toFixed(1)} V`;
		}
	},
	battery: {
		label: 'Tracker battery',
		read: (f) => {
			const v = num(f('battery'));
			return v === null ? null : `${v.toFixed(1)} V`;
		}
	},
	ignition: {
		label: 'Ignition',
		read: (f, s) => {
			const v = bool(f('ignition')) ?? bool(s.info?.ignition);
			return v === null ? null : v ? 'On' : 'Off';
		}
	},
	motion: {
		label: 'Motion',
		read: (f) => {
			const v = bool(f('motion'));
			return v === null ? null : v ? 'Yes' : 'No';
		}
	},
	sat: {
		label: 'Satellites',
		read: (f) => {
			const n = num(f('sat'));
			return n === null ? null : String(n);
		}
	},
	status: {
		label: 'Status',
		read: (_f, s) => (s.info ? statusText(s.info, s.now) : null)
	},
	lastUpdate: {
		label: 'Last update',
		read: (_f, s) => (s.info?.lastUpdate ? timeWithAge(s.info.lastUpdate, s) : null)
	}
};

/** The keys the card knows by name, in the order the settings page lists them. */
export const KNOWN_POSITION_ITEMS = Object.entries(KNOWN).map(([key, k]) => ({
	key,
	label: k.label
}));

/**
 * What the two editors of a choice of rows list (Preferences, the card's gear):
 * the known keys, then any other key the choice names, by its raw name.
 */
export function positionItemList(
	chosen: readonly string[]
): { key: string; label: string; known: boolean }[] {
	return [
		...KNOWN_POSITION_ITEMS.map((k) => ({ ...k, known: true })),
		...[...new Set(chosen)]
			.filter((k) => !Object.hasOwn(KNOWN, k))
			.map((key) => ({ key, label: key, known: false }))
	];
}

/** Switched off, a key leaves; switched on, it goes to the end. */
export function togglePositionItem(chosen: readonly string[], key: string): string[] {
	return chosen.includes(key) ? chosen.filter((k) => k !== key) : [...chosen, key];
}

/** An unknown key: the raw value of the position's field or attribute, as text. */
function rawValue(v: Value): string | null {
	if (v === null || v === undefined || v === '') return null;
	return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

/**
 * `keys` (parsePositionItems) -> the rows to draw, in that order. A key the
 * device has no value for is skipped unless ALWAYS or `held`; a key this build
 * has no name for shows its raw name and raw value.
 */
export function buildCardRows(
	keys: readonly string[],
	s: CardSource,
	held: ReadonlySet<string> = new Set()
): CardRow[] {
	const pos = (s.position ?? {}) as Record<string, Value>;
	const attrs = (pos.attributes ?? {}) as Record<string, Value>;
	// Field first, attribute second, as Traccar's StatusCard reads them.
	const own = (o: Record<string, Value>, k: string): Value =>
		Object.hasOwn(o, k) ? o[k] : undefined;
	const field = (k: string): Value =>
		k === 'attributes' ? undefined : (own(pos, k) ?? own(attrs, k));
	const rows: CardRow[] = [];
	for (const key of keys) {
		const known = Object.hasOwn(KNOWN, key) ? KNOWN[key] : undefined;
		const value = known ? known.read(field, s) : rawValue(field(key));
		if (value === null && !ALWAYS.has(key) && !held.has(key)) continue;
		const shown = typeof value === 'string' ? { value } : (value ?? { value: '–' });
		rows.push({ key, label: known?.label ?? key, ...shown });
	}
	return rows;
}
