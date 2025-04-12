import { json, error, type RequestEvent } from '@sveltejs/kit';
import { latLngToCell, getHexagonEdgeLengthAvg, gridDisk, cellToLatLng, UNITS } from 'h3-js';
import pg from 'pg'; // Use default import for pg
import type { Pool as PgPoolType } from 'pg'; // Import Pool type separately
const { Pool } = pg; // Destructure Pool value
import { dbConfig } from '$lib/config'; // Import your DB config
import { logger } from '$lib/logger'; // Assuming your logger is set up

// --- Database Pool Management ---
let pool: PgPoolType; 
function getPool() {
    if (!pool) {
        pool = new Pool(dbConfig); 
        pool.on('error', (err: Error) => logger.error('PostgreSQL pool error', { error: err }));
    }
    return pool;
}
// --- End Database Pool Management ---

// --- Helper Functions ---

/**
 * Calculate the great circle distance in kilometers between two points
 * on the earth (specified in decimal degrees) using the Haversine formula.
 */
function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const toRadians = (degrees: number): number => degrees * (Math.PI / 180);
    const R = 6371;
    const dLat = toRadians(lat2 - lat1);
    const dLon = toRadians(lon2 - lon1);
    lat1 = toRadians(lat1);
    lat2 = toRadians(lat2);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

// --- API Endpoint Logic ---

export const GET = async ({ url }: RequestEvent) => {
    logger.debug(`API /cells_in_radius START`);

    try {
        // --- 1. Parameters & Validation ---
        const latStr = url.searchParams.get('lat');
        const lonStr = url.searchParams.get('lon');
        const radiusKmStr = url.searchParams.get('radius_km');
        const resolutionStr = url.searchParams.get('resolution');

        if (!latStr || !lonStr || !radiusKmStr || !resolutionStr) {
            throw error(400, 'Missing required parameters: lat, lon, radius_km, resolution');
        }

        const lat = parseFloat(latStr);
        const lon = parseFloat(lonStr);
        const radiusKm = parseFloat(radiusKmStr);
        const resolution = parseInt(resolutionStr, 10);

        if (isNaN(lat) || isNaN(lon) || isNaN(radiusKm) || isNaN(resolution) || 
            lat < -90 || lat > 90 || lon < -180 || lon > 180 || radiusKm <= 0 || 
            resolution < 0 || resolution > 15) {
             throw error(400, 'Invalid parameter values');
        }

        // --- 2. Calculate Candidate H3 Cells ---
        let k: number;
        try {
            const avgEdgeKm = getHexagonEdgeLengthAvg(resolution, UNITS.km);
            k = (avgEdgeKm === 0) ? 1 : Math.ceil(radiusKm / avgEdgeKm) + 1;
        } catch (e: any) {
            logger.error(`Error calculating k for gridDisk`, { resolution, error: e.message });
            k = radiusKm < 10 ? 5 : 20; // Fallback k
        }

        const centerH3 = latLngToCell(lat, lon, resolution);
        const candidateCells = gridDisk(centerH3, k); 
        
        const cellsWithinRadius = candidateCells.filter(cell => {
             try {
                 const [cLat, cLon] = cellToLatLng(cell);
                 return haversine(lat, lon, cLat, cLon) <= radiusKm;
             } catch { return false; } // Ignore cells that error on conversion
        });

        // --- 3. Filter Against Database ---
        let existingCellsData: { h3Index: string; bins: Record<string, { num_points: number; average_speed: number | null }> }[] = [];
        if (cellsWithinRadius.length > 0) {
            const client = await getPool().connect();
            try {
                // Query *all* direction bins for the relevant cells
                const query = `
                    SELECT 
                        h3_index, 
                        direction_bin,
                        num_points, 
                        average_speed 
                    FROM public."kalaMaps_h3_Stats" 
                    WHERE h3_index = ANY($1::text[])
                    -- We fetch ALL device_ids here, assuming stats are pre-aggregated by bin
                    -- If you need to filter by device_id later, add it here or filter after fetch
                `;
                const queryResult = await client.query(query, [cellsWithinRadius]);

                // Group results by h3Index
                const groupedData = new Map<string, { bins: Record<string, { num_points: number; average_speed: number | null }> }>();
                
                for (const row of queryResult.rows) {
                    const h3Index = row.h3_index;
                    const bin = row.direction_bin;

                    if (!groupedData.has(h3Index)) {
                        groupedData.set(h3Index, { bins: {} });
                    }

                    const cellData = groupedData.get(h3Index)!;
                    cellData.bins[bin] = {
                        num_points: row.num_points ?? 0,
                        average_speed: row.average_speed // Keep null if null
                    };
                }

                // Convert grouped data map to the desired array format for the response
                existingCellsData = Array.from(groupedData.entries()).map(([h3Index, data]) => ({ 
                    h3Index: h3Index,
                    bins: data.bins
                }));

            } catch (dbError: any) {
                logger.error(`Database filter/stats query error`, { error: dbError.message });
                throw error(500, 'Database error retrieving cell statistics');
            } finally {
                client.release();
            }
        }

        // --- 4. Simplified Response ---
        const responseData = {
             // Return the grouped data
            cells: existingCellsData, 
            count: existingCellsData.length // Count of H3 indexes with *any* bin data
        };

        logger.debug(`API /cells_in_radius END - Found ${responseData.count} cells with binned stats`);
        return json(responseData);

    } catch (err: any) {
        if (err.status && err.body) {
             throw err; // Re-throw SvelteKit HTTP errors
        }
        logger.error(`API /cells_in_radius Unhandled error`, { error: err.message, stack: err.stack });
        throw error(500, 'An unexpected server error occurred.');
    }
};