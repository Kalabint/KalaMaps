import { error, json, type RequestEvent } from '@sveltejs/kit';
import { parseDeviceRefKey } from '$lib/deviceRef';
import { clientGone } from '$lib/server/clientGone';
import { drivenWay, headingOf, type DrivenWay } from '$lib/server/drivenWay';
import { proxyFupostaGet } from '$lib/server/fupostaProxy';
import { authorizeDevices } from '$lib/server/security/permissions';
import { queryPassTracks } from '$lib/server/storage/passes';
import { TRIP_GAP_S } from '$lib/server/storage/pulse';
import { logger } from '$lib/logger';

const DEFAULT_HORIZON_S = 120;
const MIN_HORIZON_S = 10;
const MAX_HORIZON_S = 300;
const MAX_REACH_M = 5000;
/** The pace at which the tracks are read far enough for `reach`, stops included, m/s. */
const REACH_MPS = 6;
/** Drives read, newest first, and how far beside the car they may have passed. */
const MAX_DRIVES = 80;
const PASS_RADIUS_M = 25;
/** The statistics answer in this place when the earlier drives take longer to read. */
const DRIVEN_LIMIT_MS = 1000;
const MAX_TRAIL = 40;

/**
 * GET /api/predict-path?lat=&lon=&course=&speed=&horizon=&reach=&trail=&device=
 *
 * The way ahead of a car. First read off the drives of the caller's devices that came
 * past here in this direction (drivenWay.ts); without any, or when that takes too
 * long, the walk through the H3 statistics (bp_predict_path.py). speed in km/h;
 * horizon in seconds, default 120, max 300; reach in metres, max 5000: the way goes at
 * least this far where earlier drives do, past the horizon (the statistics go by time); trail is the car's own way so far,
 * "lon,lat" joined by ";", newest first; device ("serverId:deviceId") is the car,
 * whose own drives count more. It opens nothing: which drives are read is decided by
 * the caller's grants alone.
 * Response: { source, segments: [{lon, lat, speed_kmh, heading, t_s, share}],
 * horizon_s, requested_horizon_s, complete }, for source "driven" also passes,
 * branches and ends.
 */
export async function GET(event: RequestEvent) {
	const gone = clientGone(event);
	try {
		const horizonS = horizon(event.url);
		const way = await driven(event, horizonS, gone.signal);
		if (way) {
			const end = way.segments[way.segments.length - 1].t_s;
			return json({
				...way,
				horizon_s: end,
				requested_horizon_s: horizonS,
				complete: end >= horizonS
			});
		}
		return await proxyFupostaGet(
			event.locals,
			'/api/predict-path',
			event.url,
			{ required: ['lat', 'lon'], optional: ['course', 'speed', 'horizon'] },
			gone.signal
		);
	} catch (e) {
		if (gone.signal.aborted) return new Response(null, { status: 499 });
		throw e;
	} finally {
		gone.done();
	}
}

/** A finite number from the query, null when it is not there. */
function num(url: URL, key: string): number | null {
	const raw = url.searchParams.get(key);
	if (raw === null || raw === '') return null;
	const v = Number(raw);
	if (!Number.isFinite(v)) throw error(400, `Invalid ${key}`);
	return v;
}

/** As bp_predict_path.py reads it. */
function horizon(url: URL): number {
	const h = num(url, 'horizon') ?? DEFAULT_HORIZON_S;
	return Math.max(MIN_HORIZON_S, Math.min(MAX_HORIZON_S, h));
}

const reach = (url: URL) => Math.max(0, Math.min(MAX_REACH_M, num(url, 'reach') ?? 0));

function trailOf(url: URL): [number, number][] {
	const raw = url.searchParams.get('trail');
	if (!raw) return [];
	const points = raw.split(';').map((p) => p.split(',').map(Number));
	if (points.length > MAX_TRAIL || points.some((p) => p.length !== 2 || !p.every(Number.isFinite)))
		throw error(400, 'Invalid trail');
	return points as [number, number][];
}

/** The way read off earlier drives; null hands the question to the statistics. */
async function driven(
	event: RequestEvent,
	horizonS: number,
	gone: AbortSignal
): Promise<DrivenWay | null> {
	const { url } = event;
	const lat = num(url, 'lat');
	const lng = num(url, 'lon');
	if (lat === null || lng === null || Math.abs(lat) > 85) return null;
	const trail = trailOf(url);
	const heading = headingOf({ lng, lat }, trail, num(url, 'course'));
	if (heading === null) return null;

	const auth = await authorizeDevices(event);
	const devices = auth.allowedDevices ?? [];
	if (!auth.authorized || devices.length === 0) return null;
	const now = Date.now();
	try {
		const tracks = await queryPassTracks(
			devices,
			{ lng, lat, heading },
			// The drive under way and any car beside it have no "after" yet.
			new Date(now - TRIP_GAP_S * 1000),
			{
				radiusM: PASS_RADIUS_M,
				limit: MAX_DRIVES,
				onwardS: Math.ceil(Math.max(2 * horizonS, reach(url) / REACH_MPS))
			},
			AbortSignal.any([gone, AbortSignal.timeout(DRIVEN_LIMIT_MS)])
		);
		return drivenWay(
			tracks,
			{
				lng,
				lat,
				kmh: num(url, 'speed'),
				horizonS,
				reachM: reach(url),
				at: now / 1000,
				device: parseDeviceRefKey(url.searchParams.get('device') ?? '')
			},
			trail
		);
	} catch (e) {
		if (gone.aborted) throw e;
		// Too slow is expected on a cold corridor; anything else is worth a line.
		if (!(e instanceof DOMException && e.name === 'AbortError'))
			logger.warn('predict-path: earlier drives could not be read', {
				error: e instanceof Error ? e.message : String(e)
			});
		return null;
	}
}
