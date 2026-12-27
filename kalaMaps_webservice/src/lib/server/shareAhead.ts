/**
 * The way ahead of a live share and when it gets there, from the device's own
 * earlier drives: those that came past here in this direction and went on to the
 * maker's place (docs/design/sharing.md). No outside router.
 */
import { headingOf } from '$lib/server/drivenWay';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { queryLastFix } from '$lib/server/storage/lastFix';
import { queryPassTracks, type PassTrack } from '$lib/server/storage/passes';
import { metresBetween } from '$lib/picture/track';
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
	let stand = { lng: 0, lat: 0, ts: 0, t: 0 };
	for (let i = 0; i < fixes.length; i += 3) {
		const p = { lng: fixes[i], lat: fixes[i + 1], ts: 0, speed: 0 };
		const t = fixes[i + 2];
		if (t <= 0) continue;
		if (!line.length || metresBetween(p, { ...stand, speed: 0 }) >= MIN_TRIP_EXTENT_M) {
			// A long silence with ground covered is a hole, not the way.
			if (line.length && t - stand.t >= STOP_S * 3) return null;
			stand = { ...p, t };
		} else if (t - stand.t >= STOP_S) return null;
		line.push([p.lng, p.lat]);
		if (metresBetween(p, { ts: 0, speed: 0, lat: to.lat, lng: to.lon }) <= to.radiusM)
			return { s: t, line };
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
	to: Destination
): Promise<Ahead | null> {
	const last = await queryLastFix(serverId, deviceId);
	if (!last || Date.now() - last.ts > FRESH_MS) return null;
	const car = { lng: last.lon, lat: last.lat };
	const at = { ...car, ts: last.ts };
	if (metresBetween(car, { lat: to.lat, lng: to.lon }) <= to.radiusM)
		return { arrivesAt: null, line: [], at };
	const trail = await kmQuery<{ lon: number; lat: number }>(
		`SELECT lon::float8 AS lon, lat::float8 AS lat FROM km_positions
		  WHERE server_id = $1 AND deviceid = $2 AND is_spike IS NOT TRUE
		    AND NOT (lat = 0 AND lon = 0)
		  ORDER BY fixtime DESC LIMIT 20`,
		[serverId, deviceId]
	);
	const heading = headingOf(
		car,
		trail.rows.map((r) => [r.lon, r.lat]),
		last.courseDeg
	);
	if (heading === null) return null;
	const tracks = await queryPassTracks(
		[{ serverId, deviceId }],
		{ ...car, heading },
		// The running drive is not an earlier one.
		new Date(last.ts - FRESH_MS),
		{ radiusM: SPOT_M, limit: TRACKS, onwardS: ONWARD_S }
	);
	const way = middleWay(tracks, to);
	return way && { arrivesAt: last.ts + way.s * 1000, line: [[car.lng, car.lat], ...way.line], at };
}

/** Reading the earlier drives is the cost; viewers of one link share the answer. */
const TTL_MS = 30_000;
const CACHE_MAX = 500;
const cache = new Map<string, { until: number; value: Promise<Ahead | null> }>();

export function aheadTo(
	serverId: string,
	deviceId: number,
	to: Destination
): Promise<Ahead | null> {
	const key = `${serverId}:${deviceId}:${to.lat}:${to.lon}:${to.radiusM}`;
	const now = Date.now();
	let entry = cache.get(key);
	if (!entry || entry.until <= now) {
		entry = { until: now + TTL_MS, value: estimate(serverId, deviceId, to) };
		if (cache.size >= CACHE_MAX) cache.clear();
		cache.set(key, entry);
		entry.value.catch(() => cache.delete(key));
	}
	return entry.value;
}
