/**
 * The places a user stays at, found from the stays between drives (stays.ts), and
 * which of them is home and which work. Nothing here names anything on its own:
 * the page offers, the user taps (docs/design/places.md).
 */
import { haversineM } from '$lib/utils/pulseRoutine';
import {
	placeAt,
	RADIUS_DEFAULT_M,
	RADIUS_MIN_M,
	type NamedPlace,
	type PlaceIcon
} from '$lib/utils/places';

/**
 * Ends within this of a spot's middle are that spot. The ends of one spot's stays
 * lie within some 60 m and few between 60 and 150 m, so a station and a flat a
 * street away stay two places. Pulse and Review group at PLACE_RADIUS_M.
 */
export const JOIN_M = 75;

/** A stay of one device, as far as places need it. */
export interface PlaceStay {
	/** Device key, serverId:deviceId. */
	device: string;
	/** [lon, lat] */
	at: [number, number];
	/** Epoch ms; null: unknown. */
	arrived: number | null;
	left: number | null;
	/** Seconds inside the period; null unless both ends are known. */
	insideS: number | null;
	/** Start of the drive that ended here. */
	drive: number | null;
}

export interface FoundPlace {
	/** Stable while the stays are: the named place's id, or the spot's position. */
	key: string;
	/** The user's place; null for one found. */
	place: NamedPlace | null;
	lat: number;
	lon: number;
	radiusM: number;
	stays: PlaceStay[];
}

export interface PlaceFigures {
	visits: number;
	/** Seconds; null where no stay has both ends. */
	totalS: number | null;
	/** Epoch ms of the newest arrival, or departure where no arrival is known. */
	last: number | null;
}

const median = (v: number[]): number => {
	v.sort((a, b) => a - b);
	const mid = (v.length - 1) / 2;
	return (v[Math.floor(mid)] + v[Math.ceil(mid)]) / 2;
};

/** Stays whose ends share a cell of about 10 m, weighed as one point. */
interface Bin {
	lat: number;
	lon: number;
	stays: PlaceStay[];
}

const BIN_DEG = 1e-4;
/** How near the neighbours lie that make a point dense. */
const DENSE_M = 30;

/** Cells of JOIN_M on the ground, to find the points near one. */
function gridOf(bins: readonly Bin[]) {
	const dLat = JOIN_M / 111_195;
	const cells = new Map<string, Bin[]>();
	const cell = (lat: number, lon: number): [number, number] => {
		const y = Math.floor(lat / dLat);
		const dLon = dLat / Math.max(0.01, Math.cos(((y * dLat) / 180) * Math.PI));
		return [Math.floor(lon / dLon), y];
	};
	for (const b of bins) {
		const key = cell(b.lat, b.lon).join();
		const list = cells.get(key);
		if (list) list.push(b);
		else cells.set(key, [b]);
	}
	return (lat: number, lon: number, m: number): Bin[] => {
		const out: Bin[] = [];
		const dy = m / 111_195;
		for (let y = Math.floor((lat - dy) / dLat); y <= Math.floor((lat + dy) / dLat); y++) {
			const dLon = dLat / Math.max(0.01, Math.cos(((y * dLat) / 180) * Math.PI));
			const dx = dy / Math.max(0.01, Math.cos((lat * Math.PI) / 180));
			for (let x = Math.floor((lon - dx) / dLon); x <= Math.floor((lon + dx) / dLon); x++)
				for (const b of cells.get(`${x},${y}`) ?? [])
					if (haversineM(lat, lon, b.lat, b.lon) <= m) out.push(b);
		}
		return out;
	};
}

/**
 * Spots from the stays' ends: the densest point first takes what lies within
 * JOIN_M, then stands at the median of what it took. The radius follows the
 * scatter of the ends.
 */
export function clusterStays(stays: readonly PlaceStay[]): FoundPlace[] {
	const byCell = new Map<string, Bin>();
	for (const s of stays) {
		const [lon, lat] = s.at;
		const key = `${Math.round(lat / BIN_DEG)},${Math.round(lon / BIN_DEG)}`;
		const bin = byCell.get(key);
		if (bin) bin.stays.push(s);
		else byCell.set(key, { lat, lon, stays: [s] });
	}
	const bins = [...byCell.values()];
	const near = gridOf(bins);
	const dense = new Map(
		bins.map((b) => [b, near(b.lat, b.lon, DENSE_M).reduce((n, o) => n + o.stays.length, 0)])
	);
	bins.sort((a, b) => dense.get(b)! - dense.get(a)! || a.lat - b.lat || a.lon - b.lon);

	const taken = new Set<Bin>();
	const out: FoundPlace[] = [];
	for (const seed of bins) {
		if (taken.has(seed)) continue;
		const free = (lat: number, lon: number) => near(lat, lon, JOIN_M).filter((b) => !taken.has(b));
		const ends = (of: Bin[]) => of.flatMap((b) => b.stays);
		const middle = (of: PlaceStay[]) => ({
			lat: median(of.map((s) => s.at[1])),
			lon: median(of.map((s) => s.at[0]))
		});
		let members = free(seed.lat, seed.lon);
		const first = middle(ends(members));
		const moved = free(first.lat, first.lon);
		if (moved.includes(seed)) members = moved;
		for (const b of members) taken.add(b);
		const list = ends(members);
		const at = middle(list);
		// Every end of the spot lies inside, so that naming it leaves none behind to
		// turn up as a second place beside it.
		const reach = Math.max(...list.map((s) => haversineM(at.lat, at.lon, s.at[1], s.at[0]))) + 15;
		out.push({
			key: `spot:${at.lat.toFixed(5)},${at.lon.toFixed(5)}`,
			place: null,
			...at,
			radiusM: Math.min(RADIUS_DEFAULT_M, Math.max(RADIUS_MIN_M, Math.ceil(reach / 10) * 10)),
			stays: list
		});
	}
	return out;
}

/**
 * The user's places with their stays (placeAt decides), then the spots of the
 * rest. A named place without a stay is listed too.
 */
export function findPlaces(
	stays: readonly PlaceStay[],
	named: readonly NamedPlace[]
): FoundPlace[] {
	const own = new Map<NamedPlace, FoundPlace>(
		named.map((p) => [
			p,
			{ key: `place:${p.id}`, place: p, lat: p.lat, lon: p.lon, radiusM: p.radiusM, stays: [] }
		])
	);
	const rest: PlaceStay[] = [];
	for (const s of stays) {
		const place = placeAt(named, s.at[1], s.at[0]);
		if (place) own.get(place)!.stays.push(s);
		else rest.push(s);
	}
	return [...own.values(), ...clusterStays(rest)];
}

/** What the stays of one place add up to. */
export function figuresOf(stays: readonly PlaceStay[]): PlaceFigures {
	let totalS: number | null = null;
	let last: number | null = null;
	for (const s of stays) {
		if (s.insideS !== null) totalS = (totalS ?? 0) + s.insideS;
		const t = s.arrived ?? s.left!;
		if (last === null || t > last) last = t;
	}
	return { visits: stays.length, totalS, last };
}

// ── Home and work ────────────────────────────────────────────────────────────

/** Nights a spot needs to be called home. */
export const HOME_MIN_NIGHTS = 3;
/** A working day is a weekday with this many hours at the spot between these. */
export const WORK_DAY_H = 4;
const WORK_FROM_H = 7;
const WORK_TO_H = 18;
/** Weeks with a working day a spot needs to be called work. */
export const WORK_MIN_WEEKS = 3;
/** A night is a stay over this hour. */
const NIGHT_H = 3;

/** Local days the stays cover at night, and the hours of their working days. */
function habitsOf(stays: readonly PlaceStay[], now: number) {
	const nights = new Set<number>();
	const hours = new Map<number, number>();
	for (const s of stays) {
		if (s.insideS === null) continue;
		const from = s.arrived!;
		const to = s.left ?? now;
		const day = new Date(from);
		day.setHours(0, 0, 0, 0);
		// setDate keeps midnight over a clock change.
		for (; day.getTime() < to; day.setDate(day.getDate() + 1)) {
			const at = (h: number) => new Date(day).setHours(h, 0, 0, 0);
			const night = at(NIGHT_H);
			if (from <= night && night < to) nights.add(day.getTime());
			if (day.getDay() === 0 || day.getDay() === 6) continue;
			const ms = Math.min(to, at(WORK_TO_H)) - Math.max(from, at(WORK_FROM_H));
			if (ms > 0) hours.set(day.getTime(), (hours.get(day.getTime()) ?? 0) + ms / 3_600_000);
		}
	}
	let workH = 0;
	let workDays = 0;
	const weeks = new Set<number>();
	for (const [day, h] of hours) {
		if (h < WORK_DAY_H) continue;
		// Two devices at one desk are one working day.
		workH += Math.min(h, WORK_TO_H - WORK_FROM_H);
		workDays++;
		const monday = new Date(day);
		monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
		weeks.add(monday.getTime());
	}
	return { nights: nights.size, workH, workDays, weeks: weeks.size };
}

/** Somebody sleeps there: its name is a street's, not a neighbour's. */
export const sleptAt = (stays: readonly PlaceStay[], now: number): boolean =>
	habitsOf(stays, now).nights >= HOME_MIN_NIGHTS;

/**
 * Which place to offer as Home and which as Work, by key: home has the most
 * nights, work the most working hours among the rest, on several weeks. Where
 * the nights are half as many as the working days or more, somebody lives there
 * (one who is home all day fills working hours too). Nothing
 * is offered for a word the user has given already, nor for a named place.
 */
export function homeAndWork(places: readonly FoundPlace[], now: number): Map<string, PlaceIcon> {
	const seen = places.map((p) => ({ p, ...habitsOf(p.stays, now) }));
	const out = new Map<string, PlaceIcon>();
	const has = (icon: PlaceIcon) => places.some((p) => p.place?.icon === icon);
	const home = [...seen].sort((a, b) => b.nights - a.nights)[0];
	const atHome = home && home.nights >= HOME_MIN_NIGHTS ? home.p : null;
	if (atHome && !atHome.place && !has('home')) out.set(atHome.key, 'home');
	const work = seen
		.filter(
			(s) =>
				s.p !== atHome &&
				s.p.place?.icon !== 'home' &&
				s.weeks >= WORK_MIN_WEEKS &&
				s.nights * 2 < s.workDays
		)
		.sort((a, b) => b.workH - a.workH)[0];
	if (work && !work.p.place && !has('work')) out.set(work.p.key, 'work');
	return out;
}

// ── The map ──────────────────────────────────────────────────────────────────

/** The places that together hold this share of the time, most time first. */
export function mostTime<P extends { totalS: number | null }>(
	places: readonly P[],
	share = 0.95
): P[] {
	const sorted = [...places].sort((a, b) => (b.totalS ?? 0) - (a.totalS ?? 0));
	const all = sorted.reduce((n, p) => n + (p.totalS ?? 0), 0);
	if (!all) return sorted;
	let sum = 0;
	const out: P[] = [];
	for (const p of sorted) {
		if (sum >= share * all) break;
		out.push(p);
		sum += p.totalS ?? 0;
	}
	return out;
}

/** A circle that has no room still shows, px. */
export const DOT_MIN_PX = 3;

/**
 * Radii that do not pile up: the largest circle first, each as large as the
 * ones placed before leave room for. Points in screen px, `r` the wished radius.
 */
export function roomRadii(dots: readonly { x: number; y: number; r: number }[]): number[] {
	const order = dots.map((_, i) => i).sort((a, b) => dots[b].r - dots[a].r);
	const out = new Array<number>(dots.length);
	const placed: number[] = [];
	for (const i of order) {
		let r = dots[i].r;
		for (const j of placed) {
			const room = Math.hypot(dots[i].x - dots[j].x, dots[i].y - dots[j].y) - out[j];
			if (room < r) r = Math.max(DOT_MIN_PX, room);
			if (r === DOT_MIN_PX) break;
		}
		out[i] = r;
		placed.push(i);
	}
	return out;
}

// ── Over the wire ────────────────────────────────────────────────────────────

/** A stay as /api/places/stays sends it: lon, lat, arrived, left, insideS, drive. */
export type StayRow = [number, number, number | null, number | null, number | null, number | null];

export const stayOfRow = (
	device: string,
	[lon, lat, arrived, left, insideS, drive]: StayRow
): PlaceStay => ({ device, at: [lon, lat], arrived, left, insideS, drive });

/** The periods the page offers, in days back from today; null: everything. */
export const PLACE_PERIODS = { '30d': 30, '1y': 365, all: null } as const;
export type PlacePeriod = keyof typeof PLACE_PERIODS;
