import { error, json, type RequestEvent } from '@sveltejs/kit';
import {
	resolveSoleTraccarRelay,
	fetchTraccarWindow,
	type RelayTarget,
	type TraccarPosition
} from '$lib/shared/relayDb';
import { validateShareToken } from '$lib/server/security/shareToken';
import {
	queryLodTrack,
	queryLiveTail,
	queryWindowDistanceKm,
	projectTraccarTail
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
 * "now", the live edge is filled by THREE legs so LIVE has no gap:
 *   Leg A — km_pruned beads between the coarse LOD front and the true pruned
 *     front (a dwelling device emits only fine-tier beads, so its coarse front
 *     can trail by days, leaving a dead-edge anchor).
 *   Leg B — the raw km_positions fresher than the pruned front.
 *   Leg C — a bounded Traccar prefill (now-30min, now], STRAIGHT from Traccar,
 *     pipeline-independent like the main map's /api/live-bridge trail. Legs A/B
 *     are DB-only, and the DB trails the Traccar edge ALL THE TIME: a
 *     batch-uploading tracker lands its full-rate log minutes after the fact
 *     (ingest lag p50 ~6 min, p90 ~10 min, max ~13 min),
 *     so without Leg C the last minutes of EVERY live share render as a sparse
 *     straight line toward the marker — steady state, not an outage artefact
 *     (the Traccar-prefilled
 *     main map never showed it). Leg C is the live edge's standing correctness
 *     mechanism, within the token's window.
 *
 * Legs A/B are queryLiveTail; Leg C is prefillDevice (below), short-TTL cached.
 */

// Leg C prefill window: FIXED (now-30min, now], device-level and
// token-independent (every share of a device sees the same recent Traccar
// positions; each token then applies its own view_from / last-ts filter, which
// is what anchors the prefill to that share's actual edge). 30 min covers the
// measured steady-state DB lag envelope (p90 ~10 min, max ~13 min)
// with headroom while staying hard-bounded per the no-unbounded-range JVM rule;
// a loader outage longer than this stays holey until ingestion catches up — by
// design, the window bounds Traccar's cost, not the outage.
const PREFILL_WINDOW_MS = 30 * 60_000;
// Public-page fan-out bound. /tripshare is anonymous and N viewers of one share
// poll this endpoint every ~15 s; without a cache each poll is a Traccar fetch
// per device. This collapses all viewers of a (server, device) onto AT MOST one
// upstream fetch per TTL. The promise is cached BEFORE it resolves, so a burst
// of concurrent polls coalesces onto the single in-flight request.
const PREFILL_TTL_MS = 5_000;
const prefillCache = new Map<string, { at: number; raw: Promise<TraccarPosition[]> }>();

/**
 * Recent raw Traccar positions for one device over the fixed prefill window,
 * short-TTL memoized (see PREFILL_TTL_MS). Raw (not projected) so each token can
 * run its own projectTraccarTail(afterTs) filter over the shared result. On a
 * rejected fetch the entry is evicted so the next poll retries; callers still
 * degrade to [] — a stale edge beats a 500 (see the Leg C block below).
 */
function prefillDevice(relay: RelayTarget, deviceId: number): Promise<TraccarPosition[]> {
	const key = `${relay.serverId}:${deviceId}`;
	const hit = prefillCache.get(key);
	if (hit && Date.now() - hit.at < PREFILL_TTL_MS) return hit.raw;

	const to = new Date();
	const from = new Date(to.getTime() - PREFILL_WINDOW_MS);
	const raw = fetchTraccarWindow(relay, [deviceId], from, to).catch((err) => {
		prefillCache.delete(key);
		logger.warn('share track: Leg C prefill fetch failed', {
			deviceId,
			message: err instanceof Error ? err.message : String(err)
		});
		return [] as TraccarPosition[];
	});
	prefillCache.set(key, { at: Date.now(), raw });
	return raw;
}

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

			// Leg C — Traccar prefill (avoids the straight-line tail). Legs A/B are
			// DB-only and the DB trails the Traccar edge by the tracker's batch
			// cadence at all times (see the module doc), so without this leg the
			// share's last minutes are ALWAYS a sparse straight line. Pull them
			// STRAIGHT from Traccar, exactly like the main map's /api/live-bridge
			// trail, keeping only fixes strictly newer than the last appended point.
			// Wrapped in try/catch AND fed by projectTraccarTail (which drops
			// re-adds): any failure degrades silently to the DB-only tail — a stale
			// edge beats a 500.
			try {
				const raw = await prefillDevice(relay, scope.deviceId);
				const lastTs = positions.length ? positions[positions.length - 1].ts : from.getTime();
				// afterTs = lastTs already ≥ view_from, so > lastTs stays inside the
				// share; also clamp the upper edge to the token's viewable window.
				for (const p of projectTraccarTail(raw, lastTs)) {
					if (p.ts <= windowTo) positions.push(p);
				}
			} catch (e) {
				logger.warn('share track: Leg C prefill skipped', {
					deviceId: scope.deviceId,
					message: e instanceof Error ? e.message : String(e)
				});
			}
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
