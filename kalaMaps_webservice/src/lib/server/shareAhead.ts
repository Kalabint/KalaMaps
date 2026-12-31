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
/** An estimate over for longer than this is counted again from the present. */
const OVERDUE_MS = 60_000;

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
	const stored = await kmQuery<{ lon: number; lat: number }>(
		`SELECT lon::float8 AS lon, lat::float8 AS lat FROM km_positions
		  WHERE server_id = $1 AND deviceid = $2 AND is_spike IS NOT TRUE
		    AND NOT (lat = 0 AND lon = 0)
		  ORDER BY fixtime DESC LIMIT 20`,
		[serverId, deviceId]
	);
	// Newest first: the connection's fixes, then the stored ones.
	const trail = [
		...newer.map((p): [number, number] => [p.lng, p.lat]).reverse(),
		...stored.rows.map((r): [number, number] => [r.lon, r.lat])
	];
	const heading = headingOf(car, trail, newest.courseDeg);
	if (heading === null) return null;
	const tracks = await queryPassTracks(
		[{ serverId, deviceId }],
		{ ...car, heading },
		// The running drive is not an earlier one.
		new Date(newest.ts - FRESH_MS),
		{ radiusM: SPOT_M, limit: TRACKS, onwardS: ONWARD_S }
	);
	const way = middleWay(tracks, to);
	return (
		way && {
			arrivesAt: arrival(newest.ts, way.s, Date.now()),
			line: [[car.lng, car.lat], ...way.line],
			at
		}
	);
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
