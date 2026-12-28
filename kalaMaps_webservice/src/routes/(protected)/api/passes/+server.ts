import { error, json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { authorizeDevices } from '$lib/server/security/permissions';
import {
	queryPasses,
	DEFAULT_RADIUS_M,
	MAX_PAGE,
	MAX_RADIUS_M,
	type Pass
} from '$lib/server/storage/passes';
import type { TripStats } from '$lib/server/storage/kalamapsDb';
import { sanitiseZone } from '$lib/utils/pulseWindow';
import { queryDriveAt, queryDriveStats, type Drive } from '$lib/server/storage/drives';

/**
 * Passes resolved at once. Each takes a pool connection for the extent, then
 * another for the stats; kmQueryLong's pool is 30, shared with every other request.
 */
const RESOLVE_CONCURRENCY = 6;

/**
 * The drive a pass belongs to, in the drive list's shape: the drive around the
 * middle of the pass and its totals (queryDriveAt). null when either is missing.
 */
async function driveOf(
	p: Pass,
	timeZone: string,
	seen: Map<string, Promise<TripStats | null>>
): Promise<Omit<Drive, 'startLat' | 'startLon' | 'endLat' | 'endLon'> | null> {
	const mid = new Date((Date.parse(p.first) + Date.parse(p.last)) / 2);
	const extent = await queryDriveAt(p.serverId, p.deviceId, mid);
	if (!extent) return null;
	const day = new Intl.DateTimeFormat('en-CA', { timeZone }).format(extent.from);
	const window = { startedAt: extent.from.getTime(), endedAt: extent.to.getTime() };
	// A drive of the list brings its own figures.
	if (extent.drive) {
		const { durationS, distanceM, maxKmh } = extent.drive;
		return { day, ...window, durationS, distanceM, maxKmh, cut: extent.truncated };
	}
	// Passes of one run resolve to the same extent: its totals are read once.
	const key = `${p.serverId}:${p.deviceId}:${extent.from.getTime()}`;
	let totals = seen.get(key);
	if (!totals) {
		totals = queryDriveStats(p.serverId, p.deviceId, extent);
		seen.set(key, totals);
	}
	const stats = await totals;
	if (!stats) return null;
	return {
		day,
		...window,
		durationS: stats.durationS,
		distanceM: stats.distanceKm * 1000,
		maxKmh: Math.round(stats.maxKmh),
		cut: extent.truncated
	};
}

/** `fn` over `items`, at most `limit` in flight, results in order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
	const out = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			out[i] = await fn(items[i]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return out;
}

/**
 * GET /api/passes?lng=&lat=&from=<iso>&to=<iso>[&radius_m=15][&limit=50][&offset=0][&device_ids=][&tz=]
 *
 * Every drive that passed within radius_m of a spot, one per (device, run),
 * newest first. `total` is the count before paging. Each pass carries `drive`,
 * the whole drive it belongs to as /api/drives lists it (day in `tz`); several
 * passes can name the same one. A heavy read on km_pruned,
 * so from/to are required and radius and page size are capped.
 *
 * Scope is authorizeDevices' own: no device_ids = every device the viewer may
 * see, device_ids = that subset of them.
 */
export async function GET(event: RequestEvent) {
	const { url } = event;

	const authResult = await authorizeDevices(event);
	if (!authResult.authorized) throw error(401, authResult.reason || 'Unauthorized');

	const num = (key: string, dflt?: number) => {
		const raw = url.searchParams.get(key);
		if (raw === null || raw === '') {
			if (dflt === undefined) throw error(400, `${key} is required`);
			return dflt;
		}
		const v = Number(raw);
		if (!Number.isFinite(v)) throw error(400, `Invalid ${key}`);
		return v;
	};
	const lng = num('lng');
	const lat = num('lat');
	if (lng < -180 || lng > 180 || Math.abs(lat) > 85) throw error(400, 'lng/lat out of range');
	const radius = num('radius_m', DEFAULT_RADIUS_M);
	if (radius <= 0 || radius > MAX_RADIUS_M) {
		throw error(400, `radius_m must be 0..${MAX_RADIUS_M}`);
	}
	const limit = num('limit', 50);
	const offset = num('offset', 0);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) {
		throw error(400, `limit must be 1..${MAX_PAGE}`);
	}
	if (!Number.isInteger(offset) || offset < 0) throw error(400, 'Invalid offset');

	const from = new Date(url.searchParams.get('from') ?? '');
	const to = new Date(url.searchParams.get('to') ?? '');
	if (isNaN(from.getTime()) || isNaN(to.getTime()) || from >= to) {
		throw error(400, 'from and to are required (ISO times, from < to)');
	}

	const timeZone = sanitiseZone(url.searchParams.get('tz'));
	const { total, passes } = await queryPasses(
		authResult.allowedDevices ?? [],
		{ lng, lat },
		{ from, to },
		radius,
		limit,
		offset,
		event.request.signal
	);
	const seen = new Map<string, Promise<TripStats | null>>();
	const drives = await mapLimit(passes, RESOLVE_CONCURRENCY, (p) => driveOf(p, timeZone, seen));
	return json({ total, passes: passes.map((p, i) => ({ ...p, drive: drives[i] })) });
}
