/**
 * The way ahead of a live share and when it gets there, from the device's own
 * earlier drives: those that came past here in this direction and went on to the
 * maker's place (docs/design/sharing.md). No outside router.
 */
import { headingOf } from '$lib/server/drivenWay';
import { kmQuery, prefillDevice, projectTraccarTail } from '$lib/server/storage/kalamapsDb';
import { queryLastFix } from '$lib/server/storage/lastFix';
import { queryPassTracks, type PassTrack } from '$lib/server/storage/passes';
import { haversineM } from '$lib/utils/pulseRoutine';
import type { RelayTarget } from '$lib/shared/relayDb';
import { MIN_TRIP_EXTENT_M, STOP_S } from '$lib/shared/trips';

export interface Ahead {
	/** Epoch ms; null = it is there. */
	arrivesAt: number | null;
	/** [lng, lat] from the car to the place; empty once it is there. */
	line: [number, number][];
	/**
	 * When and where the car was that this was computed for. The answer is shared
	 * between links, so each must see whether it may show that; never sent to a viewer.
	 */
	at: { ts: number; lat: number; lng: number };
}

export interface Destination {
	lat: number;
	lon: number;
	radiusM: number;
}

/** A fix older than this says nothing about where the car is heading. */
const FRESH_MS = 10 * 60_000;
/** How far onward a drive is read for the place, seconds. */
const ONWARD_S = 3 * 3600;
const TRACKS = 60;
const SPOT_M = 50;
/** The running drive's pace is read over this long behind the car, seconds. */
const PACE_S = 600;
/** Its fixes and the earlier drives' are read this far back, so a stop fits in. */
const PACE_BACK_S = 900;
/** How far into the rest of the way a slower pace still counts, seconds. */
const PACE_FADE_S = 120;
/** A stretch counts no longer than it takes at this speed (m/s): stands drop out. */
const CRAWL_MS = 2;
/** An estimate over for longer than this is counted again from the present. */
const OVERDUE_MS = 60_000;

/** A position of the running drive; `t` in epoch seconds. */
export interface OwnFix {
	lat: number;
	lon: number;
	t: number;
}

/** Seconds under way along the fixes: standing moves the arrival along by itself. */
function movingS(fixes: OwnFix[]): number {
	let s = 0;
	for (let i = 1; i < fixes.length; i++) {
		const a = fixes[i - 1];
		const b = fixes[i];
		s += Math.min(b.t - a.t, haversineM(a.lat, a.lon, b.lat, b.lon) / CRAWL_MS);
	}
	return s;
}

/**
 * How much longer than the earlier drives the running one took for the last
 * stretch, 1 to 2; 1 where there is too little to compare. `own` in time order,
 * ending at the car.
 */
export function paceOf(own: OwnFix[], tracks: PassTrack[]): number {
	const car = own.at(-1);
	if (!car) return 1;
	const from = own.findLastIndex((f) => f.t <= car.t - PACE_S);
	if (from < 0) return 1;
	const ref = own[from];
	const mine = movingS(own.slice(from));
	const theirs: number[] = [];
	for (const { fixes } of tracks) {
		let near = 100;
		let at = -1;
		for (let i = 0; i < fixes.length && fixes[i + 2] <= 0; i += 3) {
			const m = haversineM(fixes[i + 1], fixes[i], ref.lat, ref.lon);
			if (m <= near) [near, at] = [m, i];
		}
		if (at < 0) continue;
		const stretch: OwnFix[] = [];
		for (let i = at; i < fixes.length && fixes[i + 2] <= 0; i += 3)
			stretch.push({ lon: fixes[i], lat: fixes[i + 1], t: fixes[i + 2] });
		stretch.push({ lon: car.lon, lat: car.lat, t: 0 });
		const s = movingS(stretch);
		if (s > 20) theirs.push(s);
	}
	if (mine <= 20 || theirs.length < 3) return 1;
	theirs.sort((a, b) => a - b);
	// Only slower counts: a quick start is no promise of an early arrival.
	return Math.min(2, Math.max(1, mine / theirs[Math.floor(theirs.length / 2)]));
}

/** The rest of the way at the own pace, fading into that of the earlier drives. */
export const paced = (s: number, pace: number) =>
	s + (pace - 1) * PACE_FADE_S * (1 - Math.exp(-s / PACE_FADE_S));

/**
 * Epoch ms of arrival, `s` seconds from where the car was at `ts`. With no newer
 * position for longer than that way takes, nothing says the car has moved on.
 */
export const arrival = (ts: number, s: number, now: number) =>
	(ts + s * 1000 < now - OVERDUE_MS ? now : ts) + s * 1000;

/**
 * Seconds from the spot to the place along one earlier drive, and its line. null
 * when it did not get there, or stood for STOP_S on the way: that drive had
 * another errand in between.
 */
export function onwardTo(
	track: PassTrack,
	to: Destination
): { s: number; line: [number, number][] } | null {
	const { fixes } = track;
	const line: [number, number][] = [];
	// Counted from the pass itself: a silence right after it is a hole as well.
	let stand: { lng: number; lat: number; t: number } | null = null;
	for (let i = 0; i < fixes.length; i += 3) {
		const p = { lng: fixes[i], lat: fixes[i + 1] };
		const t = fixes[i + 2];
		if (t <= 0) {
			stand = { ...p, t: 0 };
			continue;
		}
		stand ??= { ...p, t: 0 };
		if (haversineM(p.lat, p.lng, stand.lat, stand.lng) >= MIN_TRIP_EXTENT_M) {
			// A long silence with ground covered is a hole, not the way.
			if (t - stand.t >= STOP_S * 3) return null;
			stand = { ...p, t };
		} else if (t - stand.t >= STOP_S) return null;
		// The fix past the window read only shows how the track went on.
		if (t > ONWARD_S) return null;
		line.push([p.lng, p.lat]);
		if (haversineM(p.lat, p.lng, to.lat, to.lon) <= to.radiusM) return { s: t, line };
	}
	return null;
}

/** The middle one of the earlier drives by their time to the place. */
export function middleWay(
	tracks: PassTrack[],
	to: Destination
): { s: number; line: [number, number][] } | null {
	const ways = tracks.map((t) => onwardTo(t, to)).filter((w) => w !== null);
	ways.sort((a, b) => a.s - b.s);
	return ways[Math.floor(ways.length / 2)] ?? null;
}

async function estimate(
	serverId: string,
	deviceId: number,
	to: Destination,
	relay: RelayTarget | null
): Promise<Ahead | null> {
	const last = await queryLastFix(serverId, deviceId);
	// Our tables trail the server's newest fixes, which the viewer already sees.
	const newer = relay
		? projectTraccarTail(prefillDevice(relay, deviceId), last?.ts ?? 0).filter(
				(p) => p.lat !== 0 || p.lng !== 0
			)
		: [];
	const head = newer.at(-1);
	const newest = head ? { ...head, lon: head.lng, courseDeg: head.course } : last;
	if (!newest || Date.now() - newest.ts > FRESH_MS) return null;
	const car = { lng: newest.lon, lat: newest.lat };
	const at = { ...car, ts: newest.ts };
	if (haversineM(car.lat, car.lng, to.lat, to.lon) <= to.radiusM)
		return { arrivesAt: null, line: [], at };
	const stored = await kmQuery<OwnFix>(
		`SELECT lon::float8 AS lon, lat::float8 AS lat, extract(epoch FROM fixtime)::float8 AS t
		   FROM km_positions
		  WHERE server_id = $1 AND deviceid = $2 AND fixtime >= $3::timestamp
		    AND is_spike IS NOT TRUE AND NOT (lat = 0 AND lon = 0)
		  ORDER BY fixtime`,
		[serverId, deviceId, new Date(newest.ts - PACE_BACK_S * 1000).toISOString()]
	);
	const own = [...stored.rows, ...newer.map((p) => ({ lat: p.lat, lon: p.lng, t: p.ts / 1000 }))];
	const heading = headingOf(
		car,
		own.map((f): [number, number] => [f.lon, f.lat]).reverse(),
		newest.courseDeg
	);
	if (heading === null) return null;
	const tracks = await queryPassTracks(
		[{ serverId, deviceId }],
		{ ...car, heading },
		// The running drive is not an earlier one.
		new Date(newest.ts - FRESH_MS),
		{ radiusM: SPOT_M, limit: TRACKS, onwardS: ONWARD_S, backS: PACE_BACK_S }
	);
	const way = middleWay(tracks, to);
	if (!way) return null;
	const pace = paceOf(
		own,
		tracks.filter((t) => onwardTo(t, to))
	);
	return {
		arrivesAt: arrival(newest.ts, paced(way.s, pace), Date.now()),
		line: [[car.lng, car.lat], ...way.line],
		at
	};
}

/** Reading the earlier drives is the cost; viewers of one link share the answer. */
const TTL_MS = 30_000;
const CACHE_MAX = 500;
const cache = new Map<string, { until: number; value: Promise<Ahead | null> }>();

export function aheadTo(
	serverId: string,
	deviceId: number,
	to: Destination,
	relay: RelayTarget | null
): Promise<Ahead | null> {
	const key = `${serverId}:${deviceId}:${to.lat}:${to.lon}:${to.radiusM}`;
	const now = Date.now();
	let entry = cache.get(key);
	if (!entry || entry.until <= now) {
		entry = { until: now + TTL_MS, value: estimate(serverId, deviceId, to, relay) };
		if (cache.size >= CACHE_MAX) cache.clear();
		cache.set(key, entry);
		entry.value.catch(() => cache.delete(key));
	}
	return entry.value;
}
