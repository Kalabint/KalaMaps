import { error, isHttpError } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { kalaMapsLayerConfig } from '$lib/config';
import { logger } from '$lib/logger';
import { pool } from '$lib/server/db';
import { authenticateAndAuthorize } from '$lib/server/traccarAuth';
import { buildMvtQuery } from '$lib/server/queries/mvt';

// Get the appropriate source table and tolerance for a zoom level
interface SourceInfo {
	layerName: string;
	tolerance: number;
}

// Modified getSourceTable to accept optional densityFactor
function getSourceTable(zoom: number, densityFactor: number | null = null): SourceInfo {
	const layer = kalaMapsLayerConfig.find(
		(config) => zoom >= config.minZoom && zoom < config.maxZoom
	);

	const targetLayer = layer || kalaMapsLayerConfig[kalaMapsLayerConfig.length - 1]; // Fallback to most detailed

	// Use provided densityFactor if valid, otherwise default
	const defaultMultiplier = 1; // Set default multiplier to 1
	const toleranceMultiplier =
		densityFactor !== null && densityFactor > 0 ? densityFactor : defaultMultiplier;

	let baseTolerance = 1; // Default tolerance
	const match = targetLayer.layerName.match(/kalaMaps_(\d+)m_/);
	if (match && match[1]) {
		baseTolerance = parseInt(match[1], 10);
	}

	// Special handling for live data layer if needed (adjust name if different)
	if (targetLayer.layerName === 'tc_positions') {
		baseTolerance = 1;
	}

	// Apply the multiplier, ensuring a minimum tolerance (e.g., 1)
	const finalTolerance = Math.max(1, baseTolerance * toleranceMultiplier);

	return {
		layerName: targetLayer.layerName,
		tolerance: finalTolerance // Use the adjusted tolerance
	};
}

export async function GET(event: RequestEvent) {
	try {
		const { params, url, fetch: svelteFetch } = event; // Destructure fetch here

		// --- 1. Authentication & Authorization ---
		const authResult = await authenticateAndAuthorize(event, svelteFetch); // Pass fetch here
		if (!authResult.authorized) {
			throw error(401, authResult.reason || 'Unauthorized');
		}

		// Check if authorization resulted in any allowed devices
		if (!authResult.allowedDeviceIds || authResult.allowedDeviceIds.length === 0) {
			logger.info(
				'MVT Gen: No allowed devices found for this request/user after authorization. Returning 204.'
			);
			// No need to query the database if no devices are allowed.
			return new Response(null, { status: 204 });
		}

		logger.debug('MVT Gen: Proceeding with allowed device IDs:', {
			count: authResult.allowedDeviceIds.length
		});

		// --- 2. Extract and Validate Parameters ---
		const z = parseInt(params.z!);
		const x = parseInt(params.x!);
		const y = parseInt(params.y!.replace('.mvt', ''));

		// Extract density factor from URL query parameters
		const densityFactorParam = url.searchParams.get('density_factor');
		const densityFactor = densityFactorParam ? parseFloat(densityFactorParam) : null;

		if (isNaN(z) || isNaN(x) || isNaN(y) || (densityFactor !== null && isNaN(densityFactor))) {
			throw error(400, 'Invalid tile coordinates or density factor');
		}

		// Get source table AND tolerance based on zoom, potentially overridden by densityFactor
		const { layerName: sourceTable, tolerance: snapTolerance } = getSourceTable(z, densityFactor);
		logger.info('Selected source info:', {
			zoom: z,
			table: sourceTable,
			tolerance: snapTolerance,
			requestedFactor: densityFactor
		}); // Update log

		// --- 3. Extract Time Range Parameters ---
		const now = new Date();
		const defaultStart = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000); // Default: 14 days

		const t_start_str = url.searchParams.get('t_start');
		const t_end_str = url.searchParams.get('t_end');

		const t_start = t_start_str ? new Date(t_start_str) : defaultStart;
		const t_end = t_end_str ? new Date(t_end_str) : now;

		// Basic validation for dates
		if (isNaN(t_start.getTime()) || isNaN(t_end.getTime())) {
			throw error(400, 'Invalid t_start or t_end date format');
		}
		if (t_start > t_end) {
			throw error(400, 't_start cannot be after t_end');
		}

		// --- 4. Generate MVT ---
		const query = buildMvtQuery(sourceTable);

		const client = await pool.connect();
		try {
			// MVT generation over dense tiles (e.g. urban corridors) can exceed the
			// pool-level statement_timeout of 5 s.  Use SET LOCAL inside a transaction
			// so the 30 s limit applies only to this query and auto-reverts on commit.
			await client.query('BEGIN');
			await client.query("SET LOCAL statement_timeout = '30s'");
			const result = await client.query(query, [
				z,
				x,
				y,
				authResult.allowedDeviceIds, // Use the verified list
				t_start.toISOString(),
				t_end.toISOString(),
				snapTolerance
			]);
			await client.query('COMMIT');

			if (result.rows.length === 0) {
				logger.warn('MVT query returned no rows, expected one row with counts/mvt.');
				return new Response(null, { status: 204 });
			}

			const row = result.rows[0];
			const mvtData = row.mvt;
			const countBefore = row.count_before_thinning || 0;
			const countAfter = row.count_after_thinning || 0;
			const thinnedCount = countBefore - countAfter;

			logger.info('Thinning results:', {
				tile: { z, x, y },
				countBefore,
				countAfter,
				thinnedCount
			});

			if (!mvtData) {
				logger.debug('No MVT data found for tile (after potential thinning)');
				return new Response(null, { status: 204 });
			}

			logger.debug('Successfully generated MVT tile');
			return new Response(mvtData, {
				status: 200,
				headers: {
					'Content-Type': 'application/x-protobuf',
					'Cache-Control': 'public, max-age=3600', // Adjust cache policy as needed
					'X-KalaMaps-Source': sourceTable
				}
			});
		} catch (queryErr) {
			await client.query('ROLLBACK').catch(() => {});
			const pgErr = queryErr as {
				message?: string;
				code?: string;
				position?: string;
				hint?: string;
				detail?: string;
				where?: string;
			};
			const errorDetails = {
				message: pgErr.message,
				code: pgErr.code,
				position: pgErr.position,
				hint: pgErr.hint,
				detail: pgErr.detail,
				where: pgErr.where
			};
			logger.error('Database Query Error:', { ...errorDetails, query: query.substring(0, 500) }); // Log query snippet
			throw error(500, JSON.stringify({ message: 'Database error processing tile request' })); // Avoid leaking details
		} finally {
			client.release();
		}
	} catch (err) {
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
	}
}
