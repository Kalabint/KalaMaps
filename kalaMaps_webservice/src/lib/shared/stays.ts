/**
 * Time at places: the stays between a device's drives, and per place what they
 * add up to. Shared by the server, the review page and the MCP tool
 * (docs/design/review.md).
 */
import { placeAt, type NamedPlace } from '$lib/utils/places';
import { haversineM, median, PLACE_RADIUS_M } from '$lib/utils/pulseRoutine';
import { dayAfter, daysBetween, weekday } from './review';

export interface StayDrive {
	startedAt: number;
	endedAt: number;
	/** [lon, lat] of its start and its end. */
	ends: [[number, number], [number, number]];
}

export interface Stay {
	/** [lon, lat] where the device stood. */
	at: [number, number];
	/** Epoch ms; null: no drive on record ends here. */
	arrived: number | null;
	/** Epoch ms; null: the device still stands there, or left without a record. */
	left: number | null;
	/** Start of the drive that ended here; it ended at `arrived`. */
	drive: number | null;
	running?: true;
	/**
	 * Epoch ms up to which it is counted: `left`, or the newest position while
	 * running; null where unknown.
	 */
	until: number | null;
	/** Seconds from arriving to `until`; null unless both are known. */
	lengthS: number | null;
	/** The part of those inside the period. */
	insideS: number | null;
}

export interface StayWindow {
	/** The period, epoch ms, `end` excluded. */
	from: number;
	end: number;
	now: number;
	/** The device's newest position, epoch ms; null: none on record. */
	seen: number | null;
}

const at5 = ([lon, lat]: [number, number]): [number, number] => [
	Math.round(lon * 1e5) / 1e5,
	Math.round(lat * 1e5) / 1e5
];

/**
 * The stays that touch the period, oldest first. `drives` are consecutive and by
 * start: those of the period, the last one before it and the first one after it,
 * so that a missing neighbour means there is none on record.
 *
 * A stay lasts from the end of one drive to the start of the next where both are
 * the same spot. Elsewhere the device was moved without a record: an arrival
 * with no end, and a departure with no arrival.
 *
 * The running stay is known as far as the device was heard from (`seen`), not to
 * now: a device that fell silent may be anywhere since.
 */
export function staysOf(
	drives: readonly StayDrive[],
	{ from, end, now, seen }: StayWindow,
	gapMs: number
): Stay[] {
	const out: Stay[] = [];
	const add = (
		at: [number, number],
		arrivedBy: StayDrive | null,
		left: number | null,
		running = false
	) => {
		const arrived = arrivedBy?.endedAt ?? null;
		const heard = running && seen !== null ? Math.min(now, seen) : null;
		// A running stay has no `left`: heard from no later than arriving, it has no end.
		const until = heard !== null && arrived !== null && heard > arrived ? heard : left;
		const whole = arrived !== null && until !== null;
		const inside = whole ? Math.min(until, end) - Math.max(arrived, from) : 0;
		const known = arrived ?? left!;
		if (whole ? inside <= 0 : known < from || known >= end) return;
		out.push({
			at: at5(at),
			arrived,
			left,
			drive: arrivedBy?.startedAt ?? null,
			...(running && { running: true as const }),
			until,
			lengthS: whole ? Math.round((until - arrived) / 1000) : null,
			insideS: whole ? Math.round(inside / 1000) : null
		});
	};
	drives.forEach((next, i) => {
		const prev = drives[i - 1];
		if (!prev) return add(next.ends[0], null, next.startedAt);
		const [a, b] = [prev.ends[1], next.ends[0]];
		if (haversineM(a[1], a[0], b[1], b[0]) <= PLACE_RADIUS_M) add(a, prev, next.startedAt);
		else {
			add(a, prev, null);
			add(b, null, next.startedAt);
		}
	});
	const last = drives.at(-1);
	// Shorter than a trip gap, the last drive may still be going on.
	if (last && now - last.endedAt >= gapMs) add(last.ends[1], last, null, true);
	return out;
}

// ── Per place ────────────────────────────────────────────────────────────────

/**
 * Spots in the order met: an item joins the first spot within PLACE_RADIUS_M, else
 * founds one. A spot stands at the mean of what it holds.
 */
export function spotsOf<T>(
	items: readonly T[],
	of: (item: T) => [number, number]
): { at: [number, number]; items: T[] }[] {
	const spots: { at: [number, number]; items: T[] }[] = [];
	for (const item of items) {
		const [lon, lat] = of(item);
		const spot = spots.find((p) => haversineM(p.at[1], p.at[0], lat, lon) <= PLACE_RADIUS_M);
		if (!spot) spots.push({ at: [lon, lat], items: [item] });
		else {
			spot.items.push(item);
			const n = spot.items.length;
			spot.at = [spot.at[0] + (lon - spot.at[0]) / n, spot.at[1] + (lat - spot.at[1]) / n];
		}
	}
	return spots;
}

/** A spot without a name has a row of its own from this many stays, or this much time. */
export const SPOT_MIN_STAYS = 3;
export const SPOT_MIN_S = 86_400;

export interface PlaceStays {
	key: string;
	kind: 'place' | 'spot' | 'other';
	/** The user's place, for kind "place". */
	place: NamedPlace | null;
	/** Centre of its stays, [lon, lat]. */
	at: [number, number];
	/** Seconds inside the period; null where no stay has both ends. */
	totalS: number | null;
	/** Stays with both ends known. */
	count: number;
	/** Local days of the period one of those covers. */
	days: number;
	/** Their mean length, seconds. */
	avgS: number | null;
	/** Newest first, those with an end unknown among them. */
	stays: Stay[];
}

export interface StayPeriod {
	/** First and last local day. */
	from: string;
	to: string;
	tz: string;
}

/** Local day and minute of the day of an instant. */
function localClock(tz: string): (ms: number) => { day: string; minute: number } {
	const fmt = new Intl.DateTimeFormat('en-CA', {
		timeZone: tz,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit'
	});
	return (ms) => {
		const p = Object.fromEntries(fmt.formatToParts(ms).map((x) => [x.type, x.value]));
		return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
	};
}

function summarise(
	row: Pick<PlaceStays, 'key' | 'kind' | 'place' | 'at'>,
	stays: Stay[],
	period: StayPeriod,
	clock: ReturnType<typeof localClock>
): PlaceStays {
	const whole = stays.filter((s) => s.insideS !== null);
	const days = new Set<string>();
	for (const s of whole) {
		const first = clock(s.arrived!).day;
		// The instant of leaving is not part of the stay: midnight starts no day.
		const last = clock(s.arrived! + s.lengthS! * 1000 - 1).day;
		const a = first < period.from ? period.from : first;
		const b = last > period.to ? period.to : last;
		for (const d of daysBetween(a, dayAfter(b))) days.add(d);
	}
	const sum = (of: (s: Stay) => number) => whole.reduce((n, s) => n + of(s), 0);
	return {
		...row,
		totalS: whole.length ? sum((s) => s.insideS!) : null,
		count: whole.length,
		days: days.size,
		avgS: whole.length ? Math.round(sum((s) => s.lengthS!) / whole.length) : null,
		stays: [...stays].sort((a, b) => (b.arrived ?? b.left!) - (a.arrived ?? a.left!))
	};
}

/**
 * One row per place the device stood in, most time first. The user's own place
 * decides first (placeAt); places of one name with a centre inside the other's
 * circle are one row. The rest are spots of PLACE_RADIUS_M, and the rare
 * ones among them one last row.
 */
export function groupStays(
	stays: readonly Stay[],
	places: readonly NamedPlace[],
	period: StayPeriod
): PlaceStays[] {
	const clock = localClock(period.tz);
	const named = new Map<NamedPlace, Stay[]>();
	const unnamed: Stay[] = [];
	for (const s of stays) {
		const [lon, lat] = s.at;
		const place = placeAt(places, lat, lon);
		if (place) {
			const list = named.get(place);
			if (list) list.push(s);
			else named.set(place, [s]);
		} else unnamed.push(s);
	}

	// The place with the most stays stands for its namesakes.
	const merged: [NamedPlace, Stay[]][] = [];
	for (const [place, list] of [...named].sort((a, b) => b[1].length - a[1].length)) {
		const same = merged.find(
			([p]) =>
				p.name === place.name &&
				haversineM(p.lat, p.lon, place.lat, place.lon) <= Math.max(p.radiusM, place.radiusM)
		);
		if (same) same[1].push(...list);
		else merged.push([place, list]);
	}

	const rows = merged.map(([place, list]) =>
		summarise(
			{ key: `place:${place.id}`, kind: 'place', place, at: [place.lon, place.lat] },
			list,
			period,
			clock
		)
	);
	const rare: Stay[] = [];
	for (const spot of spotsOf(unnamed, (s) => s.at)) {
		const row = summarise(
			{ key: `spot:${spot.items[0].at.join(',')}`, kind: 'spot', place: null, at: spot.at },
			spot.items,
			period,
			clock
		);
		if (row.count >= SPOT_MIN_STAYS || (row.totalS ?? 0) >= SPOT_MIN_S) rows.push(row);
		else rare.push(...spot.items);
	}
	rows.sort((a, b) => (b.totalS ?? -1) - (a.totalS ?? -1));
	if (rare.length)
		rows.push(
			summarise({ key: 'other', kind: 'other', place: null, at: rare[0].at }, rare, period, clock)
		);
	return rows;
}

// ── Usual times ──────────────────────────────────────────────────────────────

/** Stays of a kind a usual time needs. */
export const USUAL_MIN = 3;

/**
 * The middle value of times of day, in minutes. The day is a circle: it is cut
 * open at its widest empty stretch, so 23:50 and 00:10 meet at midnight.
 */
export function middleOfDay(minutes: readonly number[]): number {
	const s = [...minutes].sort((a, b) => a - b);
	let start = 0;
	let widest = s[0] + 1440 - s[s.length - 1];
	for (let i = 1; i < s.length; i++)
		if (s[i] - s[i - 1] > widest) {
			widest = s[i] - s[i - 1];
			start = i;
		}
	const line = s.map((_, i) => s[(start + i) % s.length] + (start + i >= s.length ? 1440 : 0));
	return Math.round(median(line)!) % 1440;
}

export interface UsualTimes {
	/** Minutes after local midnight; null under USUAL_MIN stays of the kind. */
	arrive: number | null;
	leave: number | null;
}

/**
 * When one usually arrives and leaves, by the kind of the day it happens on.
 * From stays with both ends, and only what lies inside the period.
 */
export function usualTimes(
	stays: readonly Stay[],
	period: StayPeriod
): { weekday: UsualTimes; weekend: UsualTimes } {
	const clock = localClock(period.tz);
	const seen = {
		weekday: { arrive: [] as number[], leave: [] as number[] },
		weekend: { arrive: [] as number[], leave: [] as number[] }
	};
	for (const s of stays) {
		if (s.insideS === null) continue;
		for (const [way, t] of [
			['arrive', s.arrived],
			['leave', s.left]
		] as const) {
			if (t === null) continue;
			const { day, minute } = clock(t);
			if (day < period.from || day > period.to) continue;
			seen[weekday(day) < 5 ? 'weekday' : 'weekend'][way].push(minute);
		}
	}
	const usual = (m: number[]) => (m.length < USUAL_MIN ? null : middleOfDay(m));
	const of = (k: { arrive: number[]; leave: number[] }): UsualTimes => ({
		arrive: usual(k.arrive),
		leave: usual(k.leave)
	});
	return { weekday: of(seen.weekday), weekend: of(seen.weekend) };
}

/** "20 min", "7 h 20 min", from ten hours "142 h". */
export function fmtStay(s: number): string {
	const min = Math.round(s / 60);
	if (min < 60) return `${min} min`;
	if (min >= 600) return `${Math.round(min / 60).toLocaleString('en-GB')} h`;
	return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
}
