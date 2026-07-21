import { error, json, type RequestEvent } from '@sveltejs/kit';
import { resolveSoleTraccarRelay } from '$lib/shared/relayDb';
import { validateShareToken } from '$lib/server/security/shareToken';
import {
	queryLodTrack,
	queryLiveTail,
	queryWindowDistanceKm
} from '$lib/server/storage/kalamapsDb';
import { logger } from '$lib/logger';

/**
 * Token-gated track data (PUBLIC). Serves ONLY the token's device; the
 * requested from/to/zoom window is CLAMPED server-side to the token's viewable
 * window, so nothing outside the share is reachable.
 *
 * Same LOD path as /api/trip-replay (shared queryLodTrack over the km_pruned
 * pyramid), so an arbitrary share window — 2 years+ — returns a bounded,
 * zoom-appropriate point set instead of a flat dump. When the window reaches
 * "now", queryLiveTail appends a two-leg live edge so LIVE has no gap: Leg A the
 * pruned beads between the coarse LOD front and the true pruned front (a
 * dwelling device emits only fine-tier beads, so its coarse front can trail by
 * days), Leg B the raw km_positions
 * fresher than the pruned front.
 */
export async function GET(event: RequestEvent) {
	const scope = await validateShareToken(event.params.token!);
	if (!scope) throw error(404, 'Not found');

	// Authoritative window from the token row. viewTo null = up to now (live).
	const windowFrom = scope.viewFrom.getTime();
	const windowTo = (scope.viewTo ?? new Date()).getTime();

	// Requested sub-window (inner LOD loads); absent → the full share window.
	const url = event.url;
	const fromParam = url.searchParams.get('from');
	const toParam = url.searchParams.get('to');
	const zoomParam = parseInt(url.searchParams.get('zoom') ?? '4');
	const zoom = isNaN(zoomParam) ? 4 : zoomParam;

	const reqFrom = fromParam ? new Date(fromParam).getTime() : windowFrom;
	const reqTo = toParam ? new Date(toParam).getTime() : windowTo;
	if (isNaN(reqFrom) || isNaN(reqTo)) throw error(400, 'Invalid date range');

	const from = new Date(Math.max(reqFrom, windowFrom));
	const to = new Date(Math.min(Math.max(reqTo, reqFrom), windowTo));

	// The token row carries no server: the share feed is pinned to the sole
	// enabled Traccar connection (same rule as the share WS relay).
	const relay = await resolveSoleTraccarRelay();
	if (!relay) {
		logger.error('share track: no sole Traccar relay available');
		throw error(503, 'Upstream unavailable');
	}

	try {
		const { positions, level, detail } = await queryLodTrack(
			relay.serverId,
			scope.deviceId,
			from,
			to,
			zoom
		);

		// Live tail: only when the (clamped) request actually reaches the present.
		// queryLiveTail fills (lodLastTs, now] as two legs — pruned beads up to the
		// true pruned front, then raw beyond it — so a coarse-anchored LOD end can
		// never leave the live edge stale.
		const wantsLiveTail = scope.viewTo === null && to.getTime() > Date.now() - 60_000;
		if (wantsLiveTail) {
			const lodLastTs = positions.length ? positions[positions.length - 1].ts : from.getTime();
			const tail = await queryLiveTail(relay.serverId, scope.deviceId, lodLastTs, to);
			positions.push(...tail);
		}

		logger.debug(
			`share track: ${positions.length} pts for device ${scope.deviceId} (lod<=${level}, zoom ${zoom})`
		);
		// Trip distance for the WHOLE share window (not this LOD sub-request) from the
		// odometer, so the client shows one stable, accurate figure instead of a haversine
		// sum over the loaded points that shrinks as you zoom out. Same value on every
		// response for a fixed window; grows with `now` for a live one. ~4 ms, best-effort:
		// a failure here must not fail the track load.
		let distanceKm: number | null = null;
		try {
			distanceKm = await queryWindowDistanceKm(
				relay.serverId,
				scope.deviceId,
				new Date(windowFrom),
				new Date(windowTo)
			);
		} catch (e) {
			logger.warn('share track: window distance failed', {
				message: e instanceof Error ? e.message : String(e)
			});
		}

		return json(
			{
				deviceId: scope.deviceId,
				metadata: { detail, pointCount: positions.length, distanceKm },
				positions
			},
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		logger.error('share track query error', {
			deviceId: scope.deviceId,
			message: err instanceof Error ? err.message : String(err)
		});
		throw error(500, 'Failed to load track');
	}
}
