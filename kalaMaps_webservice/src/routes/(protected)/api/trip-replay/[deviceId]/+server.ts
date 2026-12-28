import { error, json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import {
	queryLodTrack,
	queryLiveTail,
	queryWindowDistanceKm,
	projectTraccarTail,
	prefillDevice,
	reachesLiveEdge
} from '$lib/server/storage/kalamapsDb';
import { resolveTraccarRelay, resolveSoleTraccarRelay } from '$lib/shared/relayDb';
import { queryWindowDrive } from '$lib/server/storage/drives';
import { authorizeDevices } from '$lib/server/security/permissions';

type Bbox = { west: number; south: number; east: number; north: number };

/**
 * Parse an optional `bbox=west,south,east,north` param: exactly four finite
 * floats or a 400. null when the param is absent (a non-bbox overview load).
 */
function parseBbox(raw: string | null): Bbox | null {
	if (raw === null) return null;
	const n = raw.split(',').map((p) => (p.trim() === '' ? NaN : Number(p)));
	if (n.length !== 4 || !n.every(Number.isFinite)) {
		throw error(400, 'bbox must be west,south,east,north (4 finite floats)');
	}
	return { west: n[0], south: n[1], east: n[2], north: n[3] };
}

export async function GET(event: RequestEvent) {
	const { params, url } = event;

	const deviceId = parseInt(params.deviceId!);
	if (isNaN(deviceId)) throw error(400, 'Invalid device ID');
	// Optional ?server= qualifies the device. Without it we resolve to the first
	// authorized server carrying this id — deterministic, and it never merges two
	// servers' trajectories into one trip the way the old bare-deviceid query did.
	const serverId = url.searchParams.get('server');

	const authResult = await authorizeDevices(event);
	if (!authResult.authorized) throw error(401, authResult.reason || 'Unauthorized');
	const allowed = authResult.allowedDevices ?? [];
	const match = serverId
		? allowed.find((d) => d.serverId === serverId && d.deviceId === deviceId)
		: allowed.find((d) => d.deviceId === deviceId);
	if (!match) throw error(403, 'Not authorised for this device');

	const fromParam = url.searchParams.get('from');
	const toParam = url.searchParams.get('to');
	if (!fromParam || !toParam) throw error(400, 'from and to are required');

	const from = new Date(fromParam);
	const to = new Date(toParam);
	if (isNaN(from.getTime()) || isNaN(to.getTime())) throw error(400, 'Invalid date range');

	const zoom = parseInt(url.searchParams.get('zoom') ?? '14');

	// Optional viewport bbox (west,south,east,north — MapLibre-unwrapped lng/lat).
	// Present → the LOD query answers as a viewport patch (exact-geometry filter)
	// and the live tail is skipped: the live edge belongs to overview/playhead/
	// topUpTail, never a bbox fetch.
	const bbox = parseBbox(url.searchParams.get('bbox'));

	try {
		// Shared LOD track query (km_pruned pyramid) — same path as /tripshare track.
		const { positions, level, detail } = await queryLodTrack(
			match.serverId,
			deviceId,
			from,
			to,
			isNaN(zoom) ? 14 : zoom,
			bbox
		);

		// Live edge: when the replay window's upper bound reaches "now", the coarse/
		// pruned LOD front dead-ends minutes-to-hours short of a still-running trip (a
		// dwelling device emits only fine-tier keepalive beads, so its coarse front
		// trails). Give /trip-replay the SAME three-leg live edge /tripshare has, by
		// reusing the SAME functions — no parallel implementation (same live edge,
		// same module). Legs A/B (queryLiveTail) fill (lodLastTs, now] from the DB up
		// to the true pruned front then raw beyond it; Leg C (prefillDevice +
		// projectTraccarTail) prefills the last minutes STRAIGHT from Traccar, since
		// the DB trails the Traccar edge by the tracker's batch cadence at all times.
		//
		// This is a tail-on-LOAD only. Continuous following (polling/WS) is
		// deliberately NOT this endpoint's job: the shared LodTrackLoader re-requests
		// this window as the replay advances (and topUpTail no-ops on the fixed tEnd),
		// so one fresh edge per load is the whole contract here — /tripshare owns the
		// polling live view.
		const wantsLiveTail = !bbox && reachesLiveEdge(to.getTime(), Date.now());
		if (wantsLiveTail) {
			const lodLastTs = positions.length ? positions[positions.length - 1].ts : from.getTime();
			const tail = await queryLiveTail(match.serverId, deviceId, lodLastTs, to);
			positions.push(...tail);

			// Leg C — Traccar prefill, pipeline-independent like /api/live-bridge. The
			// authenticated relay is resolved by login provenance, then the sole enabled
			// connection — the SAME resolution as /api/live-bridge and the WS relay. The
			// live WS plane is single-upstream, so only prefill when that relay actually
			// serves the device's archive server (match.serverId); a cross-server relay
			// would fetch the wrong Traccar, so skip Leg C and keep the DB-only tail.
			// Wrapped in try/catch AND fed by projectTraccarTail (which drops re-adds):
			// any failure degrades silently to the DB-only tail — a stale edge beats a 500.
			try {
				const user = event.locals.user!;
				const relay =
					(user.oidcIssuer ? await resolveTraccarRelay(user.oidcIssuer) : null) ??
					(await resolveSoleTraccarRelay());
				if (relay && relay.serverId === match.serverId) {
					// LAZY: synchronous last-known window; a stale entry refreshes in the
					// background and lands on the NEXT request — this response never waits.
					const raw = prefillDevice(relay, deviceId);
					const lastTs = positions.length ? positions[positions.length - 1].ts : from.getTime();
					// afterTs = lastTs already ≥ from, so > lastTs stays inside the request;
					// clamp the upper edge to the requested `to` (same bound as Legs A/B).
					for (const p of projectTraccarTail(raw, lastTs)) {
						if (p.ts <= to.getTime()) positions.push(p);
					}
				}
			} catch (e) {
				logger.warn('Trip replay: Leg C prefill skipped', {
					deviceId,
					message: e instanceof Error ? e.message : String(e)
				});
			}
		}

		// The list's figure where the window is a drive, else the full-detail track
		// distance (queryWindowDistanceKm) of the loaded window:
		// LOD-independent, so the client shows a stable trip distance instead of a
		// haversine sum that shrinks as the track is thinned. Computed ONLY for the
		// coarse overview/tail load (no bbox, coarse zoom); a bbox/inner refine skips
		// it, so viewport moves never pay this DB round-trip. The client reads it off
		// the full-window overview and ignores the tail's narrower figure.
		let distanceKm: number | null = null;
		if (!bbox && (isNaN(zoom) ? 14 : zoom) <= 6) {
			try {
				const at = await queryWindowDrive(match.serverId, deviceId, from, to);
				distanceKm = at?.drive
					? at.drive.distanceM / 1000
					: await queryWindowDistanceKm(match.serverId, deviceId, from, to);
			} catch (e) {
				logger.warn('Trip replay: window distance failed', {
					message: e instanceof Error ? e.message : String(e)
				});
			}
		}

		logger.debug(
			`Trip replay: ${positions.length} pts for ${match.serverId}/${deviceId} from km_pruned (lod<=${level}, zoom ${zoom})`
		);
		return json(
			{
				metadata: {
					layer: `km_pruned (lod<=${level})`,
					detail,
					pointCount: positions.length,
					distanceKm
				},
				positions
			},
			{
				// A live-edge response must not be cached: a 60 s cache would re-serve a
				// stale edge to the next load. Historical windows stay privately cacheable.
				headers: { 'Cache-Control': wantsLiveTail ? 'no-store' : 'private, max-age=60' }
			}
		);
	} catch (err) {
		logger.error('Trip replay query error', {
			error: err instanceof Error ? err.message : String(err)
		});
		throw error(500, 'Failed to load trip data');
	}
}
