import { error, json, type RequestEvent } from '@sveltejs/kit';
import { shareGateOpen, shareTokenOver, validateShareToken } from '$lib/server/security/shareToken';
import { shareSource, shareWindow } from '$lib/server/shareView';
import { aheadTo, type Ahead } from '$lib/server/shareAhead';
import { inCircles } from '$lib/shared/shareRules';
import { shareUnlockCookieName } from '$lib/shared/shareUnlock';
import { queryLastFix } from '$lib/server/storage/lastFix';
import {
	queryLodTrack,
	queryLiveTail,
	queryTripStats,
	kmQuery,
	projectTraccarTail,
	prefillDevice,
	reachesLiveEdge
} from '$lib/server/storage/kalamapsDb';
import { FIT_ZOOM } from '$lib/utils/tripReplayApi';
import { logger } from '$lib/logger';
import { clientGone } from '$lib/server/clientGone';
import { rateLimit } from '$lib/server/security/rateLimiter';
import { clientKey } from '$lib/server/security/requestIdentity';

/**
 * Per client address (IPv6 by /64): 300 requests a minute. One viewer's page asks
 * for the overview every 15 s plus one viewport refine per camera settle, which the
 * page's burst debounce caps at about 1.4 a second even for a continuously moving
 * camera (about 85 a minute, most of them answered without a query); 300 is 3.5
 * times that, so a viewer panning never meets it, and several viewers behind one
 * NAT still fit. It stops a scripted flood from occupying the shared DB pool.
 */
const TRACK_RATE_MAX = 300;
const TRACK_RATE_WINDOW_MS = 60_000;

/** Highest zoom the tier ladder is asked for (the pyramid is far coarser than this). */
const ZOOM_MAX = 24;
/**
 * Pixels the viewport can show per axis, as the zoom ceiling for a bbox: heat's
 * 4096 px bound with 4x headroom for the page's 45 degree pitch.
 */
const MAX_VIEW_PX = 16384;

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

/**
 * Token-gated track data (PUBLIC). Serves ONLY the token's device; the
 * requested from/to window is CLAMPED server-side to the token's viewable
 * window, so nothing outside the share is reachable. Cost is bounded separately:
 * zoom is clamped to [0, 24] and, with a bbox, to the tier its span needs (a
 * whole-world bbox resolves to zoom 6, never the finest tier), rows are capped by
 * the LOD query, the whole-window totals are computed only for an overview (no
 * bbox, zoom <= 6), statements are cancelled when the client goes away, and each
 * client address has a request budget.
 *
 * An overview is answered at FIT_ZOOM, whatever coarse zoom it asks: the page takes
 * its colours and speed chart from it, and the coarsest tier of a short drive holds
 * little more than the first and last fix.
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
 * Legs A/B are queryLiveTail; Leg C is prefillDevice — both live in the shared
 * server layer ($lib/server/storage/kalamapsDb), reused verbatim by /trip-replay.
 */

export async function GET(event: RequestEvent) {
	const wait = rateLimit('share-track', clientKey(event), TRACK_RATE_MAX, TRACK_RATE_WINDOW_MS);
	if (wait > 0) {
		return json(
			{ message: 'Too many requests' },
			{ status: 429, headers: { 'Retry-After': String(wait), 'Cache-Control': 'no-store' } }
		);
	}

	const scope = await validateShareToken(event.params.token!);
	if (!scope) {
		if (await shareTokenOver(event.params.token!)) throw error(410, 'This link is over');
		throw error(404, 'Not found');
	}
	// Gate: a link with a secret serves no track without its unlock cookie.
	const unlock = event.cookies.get(shareUnlockCookieName(event.params.token!));
	if (!shareGateOpen(event.params.token!, scope, unlock)) throw error(403, 'Locked');

	// The link's own connection, or none for a device that sends straight here:
	// then everything but the Traccar prefill of the last minutes is in our tables.
	const source = await shareSource(scope);
	if (!source) {
		logger.error('share track: no Traccar connection for this link', {
			serverId: scope.serverId
		});
		throw error(503, 'Upstream unavailable');
	}
	const { serverId, relay } = source;

	// Authoritative window from the token row, without what the link hides.
	const seen = await shareWindow(scope, serverId);
	if (!seen.from) {
		return json(
			{ metadata: { detail: '', pointCount: 0, distanceKm: null, maxKmh: null }, positions: [] },
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	}
	const windowFrom = seen.from.getTime();
	const windowTo = seen.to.getTime();

	// Requested sub-window (inner LOD loads); absent → the full share window.
	const url = event.url;
	const fromParam = url.searchParams.get('from');
	const toParam = url.searchParams.get('to');
	const zoomParam = parseInt(url.searchParams.get('zoom') ?? '4');
	let zoom = isNaN(zoomParam) ? 4 : Math.max(0, Math.min(ZOOM_MAX, zoomParam));

	const reqFrom = fromParam ? new Date(fromParam).getTime() : windowFrom;
	const reqTo = toParam ? new Date(toParam).getTime() : windowTo;
	if (isNaN(reqFrom) || isNaN(reqTo)) throw error(400, 'Invalid date range');

	const from = new Date(Math.max(reqFrom, windowFrom));
	const to = new Date(Math.min(Math.max(reqTo, reqFrom), windowTo));

	// Optional viewport bbox (west,south,east,north — MapLibre-unwrapped lng/lat).
	// Present → the LOD query answers as a viewport patch and the live tail is
	// skipped (the live edge belongs to overview/playhead/topUpTail). The token
	// window still clamps from/to above — a bbox does not widen the reachable
	// window.
	const bbox = parseBbox(event.url.searchParams.get('bbox'));
	if (bbox) {
		// A viewport of span S degrees needs no tier finer than the zoom whose tiles show
		// it in MAX_VIEW_PX; finer asks for far more rows than a screen can draw.
		const span = Math.max(bbox.east - bbox.west, bbox.north - bbox.south, 1e-9);
		zoom = Math.max(0, Math.min(zoom, Math.floor(Math.log2((360 * MAX_VIEW_PX) / (256 * span)))));
	}

	const overview = !bbox && zoom <= 6;
	const tierZoom = overview ? FIT_ZOOM : zoom;

	const gone = clientGone(event);
	try {
		const { positions, level, detail } = await queryLodTrack(
			serverId,
			scope.deviceId,
			from,
			to,
			tierZoom,
			bbox,
			gone.signal
		);

		// Live tail: only when the (clamped) request actually reaches the present.
		// queryLiveTail fills (lodLastTs, now] as two legs — pruned beads up to the
		// true pruned front, then raw beyond it — so a coarse-anchored LOD end can
		// never leave the live edge stale. A finished window asked up to its own end gets
		// the same legs: the drive just shared is not in the archive yet.
		const wantsLiveTail =
			!bbox && (seen.live ? reachesLiveEdge(to.getTime(), Date.now()) : to.getTime() === windowTo);
		if (wantsLiveTail) {
			// The tail reads after this: with nothing from the archive, from just before the
			// window's start, so that a fix at that very instant is not left out.
			const lodLastTs = positions.length ? positions[positions.length - 1].ts : from.getTime() - 1;
			const tail = await queryLiveTail(serverId, scope.deviceId, lodLastTs, to);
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
			if (relay && seen.live)
				try {
					// LAZY: synchronous last-known window; a stale entry refreshes in the
					// background and lands on the NEXT poll — this response never waits.
					const raw = prefillDevice(relay, scope.deviceId);
					const lastTs = positions.length ? positions[positions.length - 1].ts : from.getTime() - 1;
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

		// A parked car's one fix can be too old for the live tail's raw leg.
		if (!bbox && seen.live && !positions.length) {
			const fix = await queryLastFix(serverId, scope.deviceId);
			if (fix && fix.ts >= from.getTime() && fix.ts <= to.getTime())
				positions.push({
					ts: fix.ts,
					lat: fix.lat,
					lng: fix.lon,
					speed: fix.speedKmh ?? 0,
					course: fix.courseDeg ?? 0,
					alt: fix.altitudeM ?? 0
				});
		}

		const { speed } = scope.shows;
		// The one filter for hidden ends, over everything gathered above.
		const shown = positions.filter((p) => !inCircles(p, seen.around));

		let ahead: Omit<Ahead, 'at'> | null = null;
		if (event.url.searchParams.has('ahead') && seen.live && scope.shows.to !== null) {
			try {
				// The maker's place as it is now; deleted = no way ahead.
				const place = await kmQuery<{ lat: number; lon: number; radiusM: number }>(
					`SELECT lat, lon, radius_m AS "radiusM" FROM km_places WHERE id = $1 AND user_id = $2`,
					[scope.shows.to, scope.createdBy]
				);
				// No way to a place in a hidden area: the arrival time would tell how far
				// beyond the end of the line it is.
				const to = place.rows[0];
				const found =
					to &&
					!inCircles({ lat: to.lat, lng: to.lon }, seen.around) &&
					(await aheadTo(serverId, scope.deviceId, to));
				// Computed for the car's newest position, perhaps for another link of the car:
				// sent only when this one may show that position.
				if (
					found &&
					found.at.ts >= windowFrom &&
					(!scope.viewTo || found.at.ts <= scope.viewTo.getTime()) &&
					!inCircles(found.at, seen.around)
				)
					ahead = {
						arrivesAt: found.arrivesAt,
						// Its line is from earlier drives, which pass the hidden start too.
						line: found.line.filter(([lng, lat]) => !inCircles({ lat, lng }, seen.around))
					};
			} catch (e) {
				logger.warn('share track: way ahead failed', {
					message: e instanceof Error ? e.message : String(e)
				});
			}
		}

		logger.debug(
			`share track: ${shown.length} pts for device ${scope.deviceId} (lod<=${level}, zoom ${tierZoom})`
		);
		// Distance and top speed of the WHOLE share window (not this LOD sub-request),
		// measured on the full-detail track, so the client shows stable figures instead
		// of ones taken from the loaded points, which change with the LOD. Same values on
		// every response for a fixed window; they grow with `now` for a live one. It scans
		// every km_pruned row of the window, so only an overview pays for it; the client
		// keeps its last figures when a response carries null. Best-effort: a failure
		// here must not fail the track load.
		let distanceKm: number | null = null;
		let maxKmh: number | null = null;
		if (overview) {
			try {
				const totals = await queryTripStats(
					serverId,
					scope.deviceId,
					new Date(windowFrom),
					new Date(windowTo),
					seen.around
				);
				distanceKm = totals?.distanceKm ?? null;
				maxKmh = speed ? (totals?.maxKmh ?? null) : null;
			} catch (e) {
				logger.warn('share track: window totals failed', {
					message: e instanceof Error ? e.message : String(e)
				});
			}
		}

		return json(
			{
				metadata: { detail, pointCount: shown.length, distanceKm, maxKmh },
				positions: speed ? shown : shown.map(({ speed: _, ...rest }) => rest),
				...(ahead ? { ahead } : {})
			},
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (err) {
		// The client left: nobody reads the answer, and the query was cancelled.
		if (gone.signal.aborted) return new Response(null, { status: 499 });
		logger.error('share track query error', {
			deviceId: scope.deviceId,
			message: err instanceof Error ? err.message : String(err)
		});
		throw error(500, 'Failed to load track');
	} finally {
		gone.done();
	}
}
