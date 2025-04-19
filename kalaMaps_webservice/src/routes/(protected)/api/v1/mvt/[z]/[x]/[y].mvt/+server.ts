import { error, json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import pg from 'pg';
import { dbConfig, mvtConfig, kalaMapsLayerConfig, traccarConfig } from '$lib/config';
import { logger } from '$lib/logger';
import { extractJSessionId } from '$lib/server/auth';
import { sessionCache } from '$lib/server/sessionCache'; // Import session cache

// Define the expected structure of a device object from Traccar API
interface TraccarDevice {
    id: number;
    // Add other fields if needed
}

// Initialize connection pool
const pool = new pg.Pool(dbConfig);

// Get the appropriate source table and tolerance for a zoom level
interface SourceInfo {
    layerName: string;
    tolerance: number;
}

// Modified getSourceTable to accept optional densityFactor
function getSourceTable(zoom: number, densityFactor: number | null = null): SourceInfo {
    const layer = kalaMapsLayerConfig.find(
        config => zoom >= config.minZoom && zoom < config.maxZoom
    );

    const targetLayer = layer || kalaMapsLayerConfig[kalaMapsLayerConfig.length - 1]; // Fallback to most detailed

    // Use provided densityFactor if valid, otherwise default
    const defaultMultiplier = 1; // Set default multiplier to 1
    const toleranceMultiplier = (densityFactor !== null && densityFactor > 0) ? densityFactor : defaultMultiplier; 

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

interface AuthResult {
    authorized: boolean;
    reason?: string;
    // userId?: number; // We don't have user ID easily here, focus on device IDs
    allowedDeviceIds?: number[];
}

// Updated Authentication and Authorization using Cache
async function authenticateAndAuthorize(
    event: RequestEvent, // Keep event to access cookies
    fetchFn: typeof fetch // Add fetchFn parameter
): Promise<AuthResult> {
    const reqId = Math.random().toString(36).substring(2, 8);
    logger.debug(`MVT Auth START [${reqId}]`);

    // --- 1. Get Session Cookie & ID --- 
    const rawSessionCookie = event.cookies.get(traccarConfig.sessionCookie);
    if (!rawSessionCookie) {
        logger.warn(`MVT Auth [${reqId}]: No ${traccarConfig.sessionCookie} cookie found.`);
        return { authorized: false, reason: 'Unauthorized: Missing session cookie' };
    }
    const sessionId = extractJSessionId(rawSessionCookie);
    if (!sessionId) {
        logger.warn(`MVT Auth [${reqId}]: Invalid ${traccarConfig.sessionCookie} format.`);
        return { authorized: false, reason: 'Unauthorized: Invalid session format' };
    }
    const cookieHeader = `${traccarConfig.sessionCookie}=${sessionId}`;
    // logger.debug(`MVT Auth [${reqId}]: Using session ID`, { sessionId }); // No need to log cookie value

    // --- 2. Check Cache for Authorized Devices --- 
    const { data: cachedData, needsDeviceRefresh } = sessionCache.get(sessionId);
    let trulyAuthorizedIdsSet: Set<number> | null = null;

    if (cachedData?.authorizedDeviceIds && !needsDeviceRefresh) {
        logger.debug(`MVT Auth [${reqId}]: Using cached device IDs`, { count: cachedData.authorizedDeviceIds.length });
        trulyAuthorizedIdsSet = new Set(cachedData.authorizedDeviceIds);
    } else {
        logger.debug(`MVT Auth [${reqId}]: Cache miss or device refresh needed. Fetching from Traccar...`, { 
            hasCachedData: !!cachedData, 
            needsDeviceRefresh 
        });
        // --- 3. Fetch Authorized Devices from Traccar (if needed) --- 
        const targetUrl = `${traccarConfig.apiUrl}/devices`;
        let traccarResponse;
        try {
            traccarResponse = await fetchFn(targetUrl, { // Use fetchFn
                method: 'GET',
                headers: { 'Cookie': cookieHeader, 'Accept': 'application/json' }
            });

            if (!traccarResponse.ok) {
                logger.warn(`MVT Auth [${reqId}]: Traccar /devices call failed`, { status: traccarResponse.status, statusText: traccarResponse.statusText });
                // Don't invalidate entire session, just fail this request
                return { authorized: false, reason: `Failed to fetch authorized devices: ${traccarResponse.statusText}` };
            }

            const devicesData: TraccarDevice[] = await traccarResponse.json();
            if (!Array.isArray(devicesData)) {
                logger.error(`MVT Auth [${reqId}]: Traccar /devices response was not an array.`);
                return { authorized: false, reason: 'Invalid response format from authorization server' };
            }
            
            const fetchedDeviceIds = devicesData.map(d => d.id).filter(id => typeof id === 'number');
            trulyAuthorizedIdsSet = new Set(fetchedDeviceIds);
            logger.debug(`MVT Auth [${reqId}]: Fetched authorized device IDs from Traccar`, { count: trulyAuthorizedIdsSet.size });

            // --- 3a. Update Cache --- 
            sessionCache.setDeviceIds(sessionId, fetchedDeviceIds);

        } catch (fetchError: any) {
            logger.error(`MVT Auth [${reqId}]: Error fetching authorized devices from Traccar`, { message: fetchError.message });
            // If fetch fails, we can't authorize based on devices
            return { authorized: false, reason: 'Could not connect to authorization server to verify devices' };
        }
    }
    
    if (trulyAuthorizedIdsSet === null) {
        // This case should ideally not happen if logic above is correct
        logger.error(`MVT Auth [${reqId}]: Failed to determine authorized devices.`);
        return { authorized: false, reason: 'Internal error verifying device authorization' };
    }

    // --- 4. Get Requested Device IDs from URL --- 
    const requestedDeviceIdsStr = event.url.searchParams.get('device_ids');
    if (!requestedDeviceIdsStr) {
        logger.debug(`MVT Auth [${reqId}]: No device_ids param, returning all authorized`, { count: trulyAuthorizedIdsSet.size });
        return { 
            authorized: true, 
            allowedDeviceIds: Array.from(trulyAuthorizedIdsSet) 
        };
    }

    const requestedDeviceIds = requestedDeviceIdsStr
        .split(',')
        .map(id => parseInt(id.trim()))
        .filter(id => !isNaN(id));

    if (requestedDeviceIds.length === 0) {
        logger.warn(`MVT Auth [${reqId}]: Invalid device_ids format or empty list`, { input: requestedDeviceIdsStr });
        return { authorized: false, reason: 'Invalid or empty device_ids format' };
    }
    // logger.debug(`MVT Auth [${reqId}]: Parsed requested device IDs`, { count: requestedDeviceIds.length });

    // --- 5. Intersect Requested with Authorized --- 
    const allowedDeviceIds = requestedDeviceIds.filter(id => trulyAuthorizedIdsSet!.has(id)); // Use non-null assertion as we check above

    logger.debug(`MVT Auth [${reqId}]: Filtered allowed device IDs`, { count: allowedDeviceIds.length });

    // --- 6. Return Result ---
    return { 
        authorized: true, 
        allowedDeviceIds: allowedDeviceIds 
    };
}

export async function GET(event: RequestEvent) {
    try {
        const { params, url, fetch: svelteFetch } = event; // Destructure fetch here

        // logger.info('MVT request params:', { params, query: Object.fromEntries(url.searchParams) });

        // --- 1. Authentication & Authorization --- 
        const authResult = await authenticateAndAuthorize(event, svelteFetch); // Pass fetch here
        if (!authResult.authorized) {
            throw error(401, authResult.reason || 'Unauthorized');
        }
        
        // Check if authorization resulted in any allowed devices
        if (!authResult.allowedDeviceIds || authResult.allowedDeviceIds.length === 0) {
            logger.info('MVT Gen: No allowed devices found for this request/user after authorization. Returning 204.');
            // No need to query the database if no devices are allowed.
            return new Response(null, { status: 204 }); 
        }
        
        logger.debug('MVT Gen: Proceeding with allowed device IDs:', { count: authResult.allowedDeviceIds.length });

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

        // logger.info('Processed tile coordinates:', { z, x, y });

        // Get source table AND tolerance based on zoom, potentially overridden by densityFactor
        const { layerName: sourceTable, tolerance: snapTolerance } = getSourceTable(z, densityFactor);
        logger.info('Selected source info:', { zoom: z, table: sourceTable, tolerance: snapTolerance, requestedFactor: densityFactor }); // Update log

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
        const query = `
            WITH bounds AS (
                SELECT 
                    ST_TileEnvelope($1::integer, $2::integer, $3::integer) AS bbox_3857,
                    ST_Transform(ST_TileEnvelope($1::integer, $2::integer, $3::integer), 4326) AS bbox_4326
            ),
            transformed AS (
                SELECT 
                    p.deviceid,
                    p.geom,
                    extract(epoch from p.fixtime)::integer AS "timestamp", -- Quoted timestamp
                    p.speed::float,
                    p.course::float AS direction,
                    p.altitude::float,
                    ST_Transform(p.geom, 3857) AS geom_3857
                FROM "${sourceTable}" p, bounds
                WHERE p.deviceid = ANY($4) -- Use the AUTHORIZED device IDs
                  AND p.fixtime BETWEEN $5 AND $6
                  AND ST_Intersects(p.geom, bounds.bbox_4326)
            ),
            snapped AS (
                SELECT
                    *,
                    ST_SnapToGrid(geom_3857, $7::float) AS snapped_geom -- Use dynamic tolerance
                FROM transformed
            ),
            ranked AS (
                SELECT
                    deviceid,
                    geom,
                    "timestamp",
                    speed,
                    direction,
                    snapped_geom,
                    ROW_NUMBER() OVER (PARTITION BY deviceid, snapped_geom ORDER BY "timestamp" DESC) AS rn
                FROM snapped
            ),
            filtered AS (
                SELECT * FROM ranked WHERE rn = 1
            ),
            mvt_geom AS (
                SELECT
                    ST_AsMVTGeom(
                        ST_Transform(filtered.geom, 3857),
                        bounds.bbox_3857,
                        ${mvtConfig.extent},
                        ${mvtConfig.buffer},
                        ${mvtConfig.clip}
                    ) AS geom,
                    filtered.deviceid,
                    filtered."timestamp",
                    filtered.speed,
                    filtered.direction
                FROM filtered, bounds
            )
            SELECT
                (SELECT ST_AsMVT(mvt_geom.*, 'base_features', ${mvtConfig.extent}) FROM mvt_geom) AS mvt,
                (SELECT count(*) FROM transformed)::integer AS count_before_thinning,
                (SELECT count(*) FROM filtered)::integer AS count_after_thinning;
        `;

        // logger.debug('Executing MVT query with params:', {
        //     z, x, y,
        //     sourceTable,
        //     snapTolerance,
        //     allowedDeviceIds: authResult.allowedDeviceIds,
        //     t_start: t_start.toISOString(),
        //     t_end: t_end.toISOString()
        // });

        const client = await pool.connect();
        try {
            const result = await client.query(query, [
                z, x, y,
                authResult.allowedDeviceIds, // Use the verified list
                t_start.toISOString(),
                t_end.toISOString(),
                snapTolerance
            ]);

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
        } catch (queryErr: any) {
            const errorDetails = {
                message: queryErr.message,
                code: queryErr.code,
                position: queryErr.position,
                hint: queryErr.hint,
                detail: queryErr.detail,
                where: queryErr.where
            };
            logger.error('Database Query Error:', { ...errorDetails, query: query.substring(0, 500) }); // Log query snippet
            throw error(500, JSON.stringify({ message: "Database error processing tile request" })); // Avoid leaking details
        } finally {
            client.release();
        }
    } catch (err: any) {
        // Handle errors thrown by error() helper or other unexpected errors
        if (err.status) { // If it's a SvelteKit HttpError
            logger.error(`MVT Generation Error (${err.status}):`, { body: err.body });
            throw err; // Re-throw SvelteKit errors
        } else {
            logger.error('Unknown MVT Generation Error:', {
                error: err,
                message: err.message || 'Unknown error',
                stack: err.stack || 'No stack trace'
            });
            throw error(500, `Failed to generate map tile: ${err.message || 'Unknown internal error'}`);
        }
    }
} 