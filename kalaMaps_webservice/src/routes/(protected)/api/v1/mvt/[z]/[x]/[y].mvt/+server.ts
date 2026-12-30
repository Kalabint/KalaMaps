import { error, isHttpError } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { kmQueryLong, resolvePrunedTier } from '$lib/server/storage/kalamapsDb';
import { clientGone } from '$lib/server/clientGone';
import { archiveCacheControl } from '$lib/server/demo';
import { authorizeDevices } from '$lib/server/security/permissions';
import { buildPrunedMvtQuery } from '$lib/server/storage/queries/mvt';

// The map's tile source is the pruner output km_pruned (kalamaps_db); the zoom->LOD
// level + snap tolerance come from km_tiers via resolvePrunedTier.
const SOURCE_TABLE = 'km_pruned';

export async function GET(event: RequestEvent) {
	const gone = clientGone(event);
	try {
		const { params, url } = event;

		// --- 1. Authentication & Authorization ---
		const authResult = await authorizeDevices(event);
		if (!authResult.authorized) {
			throw error(401, authResult.reason || 'Unauthorized');
		}
		if (!authResult.allowedDevices || authResult.allowedDevices.length === 0) {
			logger.info('MVT Gen: No allowed devices after authorization. Returning 204.');
			return new Response(null, { status: 204 });
		}

		// --- 2. Extract and Validate Parameters ---
		const z = parseInt(params.z!);
		const x = parseInt(params.x!);
		const y = parseInt(params.y!.replace('.mvt', ''));
		const densityFactorParam = url.searchParams.get('density_factor');
		const densityFactor = densityFactorParam ? parseFloat(densityFactorParam) : null;
		if (isNaN(z) || isNaN(x) || isNaN(y) || (densityFactor !== null && isNaN(densityFactor))) {
			throw error(400, 'Invalid tile coordinates or density factor');
		}

		// --- 3. Time Range ---
		const now = new Date();
		const defaultStart = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000); // Default: 14 days
		const t_start_str = url.searchParams.get('t_start');
		const t_end_str = url.searchParams.get('t_end');
		const t_start = t_start_str ? new Date(t_start_str) : defaultStart;
		const t_end = t_end_str ? new Date(t_end_str) : now;
		if (isNaN(t_start.getTime()) || isNaN(t_end.getTime())) {
			throw error(400, 'Invalid t_start or t_end date format');
		}
		if (t_start > t_end) {
			throw error(400, 't_start cannot be after t_end');
		}

		// --- 4. Generate MVT from km_pruned. The LOD level is resolved from cached
		// km_tiers and inlined as a literal so the per-level partial GiST indexes
		// match; tolerance is the pre-computed snap grid size. kmQueryLong raises the
		// statement timeout to 30 s for a dense or cold tile. ---
		// Taken before the read: a tile read while the demo data is written stays a part of it.
		const cacheControl = archiveCacheControl();
		const { level, tolerance } = await resolvePrunedTier(z, densityFactor);
		// (server_id, deviceid) pairs as two parallel arrays — the query unnests them
		// into a pair set so device N on server A never matches device N on server B.
		const serverIds = authResult.allowedDevices.map((d) => d.serverId);
		const deviceIds = authResult.allowedDevices.map((d) => d.deviceId);
		// ADAPTIVE DEPTH — two attempts, BOTH reverted.
		//
		// (1) Feature-count target. Cannot see scan cost, so where traces overlap heavily
		//     (many rows, few distinct features) it never reached the target and paid for
		//     every level: one dense viewport 6,830 ms / another 6,066 ms per 4x3 viewport,
		//     WORSE than the fixed tier's 3,887 ms.
		// (2) Global per-tile time budget. Faster (a dense viewport 1,883 ms, Zurich 682 ms,
		//     0-17 % features lost) but WRONG: one budget shared across all selected devices
		//     lets a dense device starve the others. A parked device emitting thousands of
		//     points in one spot exhausts the budget at a shallow level, and a second device
		//     that drove through that spot is never rendered deep enough to appear. Density
		//     of one device must never suppress another.
		//
		// The fix is per-device depth, which the query already permits: dedup PARTITIONs BY
		// (server_id, deviceid), so per-device results compose EXACTLY — Tile(D1 u D2) =
		// Tile(D1) u Tile(D2). Each device needs its own budget share and its own literal
		// d_log2 (a UNION branch per device keeps the per-tier partial GiST matching).
		// Not built yet.
		const result = await kmQueryLong(
			buildPrunedMvtQuery(level),
			[z, x, y, serverIds, deviceIds, t_start.toISOString(), t_end.toISOString(), tolerance],
			{ jit: false, signal: gone.signal }
		);

		if (result.rows.length === 0) {
			logger.warn('MVT query returned no rows, expected one row with mvt.');
			return new Response(null, { status: 204 });
		}

		const row = result.rows[0];
		const mvtData = row.mvt;

		logger.info('MVT tile:', {
			tile: { z, x, y },
			source: SOURCE_TABLE,
			lodUsed: level,
			servers: [...new Set(serverIds)],
			deviceCount: serverIds.length
		});

		if (!mvtData) {
			logger.debug('No MVT data found for tile (after potential thinning)');
			return new Response(null, { status: 204 });
		}

		return new Response(mvtData, {
			status: 200,
			headers: {
				'Content-Type': 'application/x-protobuf',
				// private: the tile is a signed-in user's devices (heat uses the same).
				'Cache-Control': cacheControl,
				'X-KalaMaps-Source': SOURCE_TABLE
			}
		});
	} catch (err) {
		// The client dropped the tile; nobody reads the answer.
		if (gone.signal.aborted) return new Response(null, { status: 499 });
		// Handle errors thrown by error() helper or other unexpected errors
		if (isHttpError(err)) {
			logger.error(`MVT Generation Error (${err.status}):`, { body: err.body });
			throw err; // Re-throw SvelteKit errors
		} else {
			const message = err instanceof Error ? err.message : String(err);
			logger.error('Unknown MVT Generation Error:', {
				error: err,
				message: message || 'Unknown error',
				stack: err instanceof Error ? err.stack : 'No stack trace'
			});
			throw error(500, `Failed to generate map tile: ${message || 'Unknown internal error'}`);
		}
	} finally {
		gone.done();
	}
}
