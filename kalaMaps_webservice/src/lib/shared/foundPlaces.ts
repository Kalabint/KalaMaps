/**
 * The places a user stays at, found from the stays between drives (stays.ts), and
 * which of them is home and which work. Nothing here names anything on its own:
 * the page offers, the user taps (docs/design/places.md).
 */
import { haversineM, median } from '$lib/utils/pulseRoutine';
import {
	clipName,
	placeAt,
	PLACE_WORDS,
	RADIUS_DEFAULT_M,
	RADIUS_MIN_M,
	type DismissedPlace,
	type NamedPlace,
	type PlaceIcon
} from '$lib/utils/places';
import type { Stay } from './stays';

/**
 * Ends within this of a spot's middle are that spot. The ends of one spot's stays
 * lie within some 60 m and few between 60 and 150 m, so a station and a flat a
 * street away stay two places. Pulse and Review group at PLACE_RADIUS_M.
 */
export const JOIN_M = 75;

/** A stay of one device (serverId:deviceId), as far as places need it. */
export type PlaceStay = Pick<Stay, 'at' | 'arrived' | 'left' | 'insideS' | 'drive' | 'until'> & {
	device: string;
};

export interface FoundPlace {
	/** Stable while the stays are: the named place's id, or the spot's position. */
	key: string;
	/** The user's place; null for one found. */
	place: NamedPlace | null;
	/**
	 * Dismissed by the user: never shown, but kept, so that its word passes to no
	 * other spot and its time still counts in the device's total.
	 */
	dismissed: boolean;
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
			lat: median(of.map((s) => s.at[1]))!,
			lon: median(of.map((s) => s.at[0]))!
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
			dismissed: false,
			...at,
			radiusM: Math.min(RADIUS_DEFAULT_M, Math.max(RADIUS_MIN_M, Math.ceil(reach / 10) * 10)),
			stays: list
		});
	}
	return out;
}

/**
 * The user's places with their stays (placeAt decides), then the dismissed
 * circles with theirs, then the spots of the rest. A named place without a stay
 * is listed too. A named place goes first, so that naming a dismissed spot
 * brings it back.
 */
export function findPlaces(
	stays: readonly PlaceStay[],
	named: readonly NamedPlace[],
	dismissed: readonly DismissedPlace[] = []
): FoundPlace[] {
	const own = new Map<NamedPlace, FoundPlace>(
		named.map((p) => [
			p,
			{
				key: `place:${p.id}`,
				place: p,
				dismissed: false,
				lat: p.lat,
				lon: p.lon,
				radiusM: p.radiusM,
				stays: []
			}
		])
	);
	const gone = new Map<DismissedPlace, FoundPlace>(
		dismissed.map((d) => [
			d,
			{
				key: `dismissed:${d.id}`,
				place: null,
				dismissed: true,
				lat: d.lat,
				lon: d.lon,
				radiusM: d.radiusM,
				stays: []
			}
		])
	);
	const rest: PlaceStay[] = [];
	for (const s of stays) {
		const place = placeAt(named, s.at[1], s.at[0]);
		if (place) {
			own.get(place)!.stays.push(s);
			continue;
		}
		const circle = placeAt(dismissed, s.at[1], s.at[0]);
		if (circle) gone.get(circle)!.stays.push(s);
		else rest.push(s);
	}
	return [...own.values(), ...gone.values(), ...clusterStays(rest)];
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
function habitsOf(stays: readonly PlaceStay[]) {
	const nights = new Set<number>();
	const hours = new Map<number, number>();
	for (const s of stays) {
		if (s.insideS === null) continue;
		// The part inside the range asked for: `until` ends there at the latest.
		const to = s.until!;
		const from = to - s.insideS * 1000;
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
		workH += h;
		workDays++;
		const monday = new Date(day);
		monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
		weeks.add(monday.getTime());
	}
	return { nights: nights.size, workH, workDays, weeks: weeks.size };
}

/** Somebody sleeps there: its name is a street's, not a neighbour's. */
export const sleptAt = (stays: readonly PlaceStay[]): boolean =>
	habitsOf(stays).nights >= HOME_MIN_NIGHTS;

/** What one device's stays offer: at most one spot as Home and one as Work. */
function habitualOf(places: readonly FoundPlace[]) {
	const seen = places.map((p) => ({ p, ...habitsOf(p.stays) }));
	const has = (icon: PlaceIcon, at: (s: (typeof seen)[number]) => boolean) =>
		seen.some((s) => s.p.place?.icon === icon && at(s));
	const slept = (s: (typeof seen)[number]) => s.nights >= HOME_MIN_NIGHTS;
	const worked = (s: (typeof seen)[number]) => s.weeks >= WORK_MIN_WEEKS;
	const home = [...seen].sort((a, b) => b.nights - a.nights)[0];
	const atHome = home && slept(home) ? home : null;
	const listed = worthListing(places);
	const work = seen
		.filter(
			(s) =>
				listed.has(s.p) &&
				s.p !== atHome?.p &&
				s.p.place?.icon !== 'home' &&
				worked(s) &&
				s.nights * 2 < s.workDays
		)
		.sort((a, b) => b.workH - a.workH)[0];
	// A dismissed spot stays the home or the work, so that neither word moves on.
	const free = (p: FoundPlace) => !p.place && !p.dismissed;
	return {
		home:
			atHome && listed.has(atHome.p) && free(atHome.p) && !has('home', slept)
				? { key: atHome.p.key, weight: atHome.nights }
				: null,
		work:
			work && free(work.p) && !has('work', worked) ? { key: work.p.key, weight: work.workH } : null
	};
}

export interface OfferedWord {
	name: string;
	icon: 'home' | 'work';
}

/**
 * Which places to offer as Home and Work, by key, asked for each device with its
 * own stays: home has the most nights, work the most working hours among the
 * rest, on several weeks. Where the nights are half as many as the working days
 * or more, somebody lives there (one who is home all day fills working hours
 * too). A word goes only to a spot the list's rule takes for that device
 * (worthListing). Nothing is offered for a named place, nor to a device that already
 * sleeps (works) at a place of that icon. A spot that is home to one device and
 * work to another is Home.
 *
 * With more than one home (or work) among all devices the word carries the name
 * of the device with most nights (working hours) there.
 */
export function homeAndWork(
	places: readonly FoundPlace[],
	deviceNames: ReadonlyMap<string, string>
): Map<string, OfferedWord> {
	const own = new Map<string, Map<string, PlaceStay[]>>();
	for (const p of places)
		for (const s of p.stays) {
			let spots = own.get(s.device);
			if (!spots) own.set(s.device, (spots = new Map()));
			const stays = spots.get(p.key);
			if (stays) stays.push(s);
			else spots.set(p.key, [s]);
		}
	/** Per word, by spot: the device with the most there. */
	const offered = {
		home: new Map<string, { device: string; weight: number }>(),
		work: new Map<string, { device: string; weight: number }>()
	};
	// In the order of the keys, so that a tie does not depend on which read came first.
	for (const device of [...own.keys()].sort()) {
		const spots = own.get(device)!;
		const mine = places.flatMap((p) => {
			const stays = spots.get(p.key);
			return stays ? [{ ...p, stays }] : [];
		});
		const got = habitualOf(mine);
		for (const icon of ['home', 'work'] as const) {
			const spot = got[icon];
			if (spot && spot.weight > (offered[icon].get(spot.key)?.weight ?? 0))
				offered[icon].set(spot.key, { device, weight: spot.weight });
		}
	}
	// The user's own count too: beside their Home a second one needs a name.
	const count = (icon: 'home' | 'work') =>
		new Set([
			...offered[icon].keys(),
			...places.filter((p) => p.place?.icon === icon).map((p) => p.key)
		]).size;
	const homes = count('home');
	const out = new Map<string, OfferedWord>();
	for (const icon of ['work', 'home'] as const) {
		const several = homes > 1 || count(icon) > 1;
		for (const [key, { device }] of offered[icon]) {
			const who = several ? deviceNames.get(device) : undefined;
			const word = PLACE_WORDS[icon];
			out.set(key, { name: who ? clipName(`${word} · ${who}`) : word, icon });
		}
	}
	return out;
}

// ── The list ─────────────────────────────────────────────────────────────────

/** A place is listed that holds this share of the time of one device's stays. */
export const LIST_SHARE = 0.01;

/** The places where some device spends LIST_SHARE of its own time at stays. */
export function worthListing<P extends { stays: readonly PlaceStay[] }>(
	places: readonly P[]
): Set<P> {
	const total = new Map<string, number>();
	const each = places.map((p) => {
		const here = new Map<string, number>();
		for (const s of p.stays) {
			if (s.insideS === null) continue;
			here.set(s.device, (here.get(s.device) ?? 0) + s.insideS);
			total.set(s.device, (total.get(s.device) ?? 0) + s.insideS);
		}
		return here;
	});
	return new Set(
		places.filter((_, i) =>
			[...each[i]].some(([device, s]) => s > 0 && s >= LIST_SHARE * total.get(device)!)
		)
	);
}

// ── The map ──────────────────────────────────────────────────────────────────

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

/** A stay as /api/places/stays sends it: lon, lat, arrived, left, insideS, drive, until. */
export type StayRow = [
	number,
	number,
	number | null,
	number | null,
	number | null,
	number | null,
	number | null
];

export const stayOfRow = (
	device: string,
	[lon, lat, arrived, left, insideS, drive, until]: StayRow
): PlaceStay => ({ device, at: [lon, lat], arrived, left, insideS, drive, until });

/** The range the places page starts with and Pulse's places map reads. */
export const lastYear = (now: Date): [Date, Date] => [
	new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()),
	now
];
