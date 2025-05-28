import { json, error, type RequestEvent } from '@sveltejs/kit';
import { latLngToCell, getHexagonEdgeLengthAvg, gridDisk, cellToLatLng, UNITS, polygonToCells } from 'h3-js';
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

// --- API Endpoint Logic ---

export const GET = async ({ url }: RequestEvent) => {
    logger.debug(`API /cells_in_bounds START`);

    try {
        // --- 1. Parameters & Validation (Using Bounds) ---
        const minLatStr = url.searchParams.get('minLat');
        const minLonStr = url.searchParams.get('minLon');
        const maxLatStr = url.searchParams.get('maxLat');
        const maxLonStr = url.searchParams.get('maxLon');
        const resolutionStr = url.searchParams.get('resolution');

        if (!minLatStr || !minLonStr || !maxLatStr || !maxLonStr || !resolutionStr) {
            throw error(400, 'Missing required parameters: minLat, minLon, maxLat, maxLon, resolution');
        }

        const minLat = parseFloat(minLatStr);
        const minLon = parseFloat(minLonStr);
        const maxLat = parseFloat(maxLatStr);
        const maxLon = parseFloat(maxLonStr);
        const resolution = parseInt(resolutionStr, 10);

        if (isNaN(minLat) || isNaN(minLon) || isNaN(maxLat) || isNaN(maxLon) || isNaN(resolution) || 
            minLat < -90 || minLat > 90 || maxLat < -90 || maxLat > 90 || minLat >= maxLat ||
            minLon < -180 || minLon > 180 || maxLon < -180 || maxLon > 180 || minLon >= maxLon || // Simple longitude check (doesn't handle antimeridian)
            resolution < 0 || resolution > 15) {
             // Add more robust validation, especially for antimeridian crossing if needed
             logger.warn('Invalid parameters received', { minLat, minLon, maxLat, maxLon, resolution });
             throw error(400, 'Invalid parameter values');
        }

        // --- 2. Calculate Candidate H3 Cells using Bounds ---
        let cellsInBounds: string[] = [];
        try {
            // Define the polygon representing the bounding box using the correct type
            const bboxPolygon: Array<[number, number]> = [
                [minLat, minLon], // SW
                [maxLat, minLon], // NW
                [maxLat, maxLon], // NE
                [minLat, maxLon]  // SE
            ];

            // Get H3 cells covering the polygon
            cellsInBounds = polygonToCells(bboxPolygon, resolution);

            // Optional: Add filtering if polygonToCells is too broad or includes too many exterior cells
            // e.g., check if cell center is within bounds: `isPointInPolygon([cLat, cLon], geoPolygon)`

        } catch (e: any) {
            logger.error(`Error getting H3 cells for polygon`, { minLat, minLon, maxLat, maxLon, resolution, error: e.message });
            // Handle error appropriately, maybe return empty or throw 500
            throw error(500, 'Error processing H3 cells for bounds');
        }

        if (cellsInBounds.length === 0) {
            logger.debug('No H3 cells found covering the provided bounds.');
            return json({ cells: [], count: 0 }); // Return empty if no cells cover the area
        }

        // --- 3. Filter Against Database ---
        let existingCellsData: { h3Index: string; bins: Record<string, { num_points: number; average_speed: number | null }> }[] = [];
        // Check cellsInBounds instead of cellsWithinRadius
        if (cellsInBounds.length > 0) {
            const client = await getPool().connect();
            try {
                // Query uses the cells derived from the bounds
                const query = `
                    SELECT 
                        h3_index, 
                        direction_bin,
                        num_points, 
                        average_speed 
                    FROM public."kalaMaps_h3_Stats" 
                    WHERE h3_index = ANY($1::text[])
                `;
                // Pass cellsInBounds to the query
                const queryResult = await client.query(query, [cellsInBounds]);

                // Grouping logic remains the same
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

                // Convert grouped data map remains the same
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
            cells: existingCellsData, 
            count: existingCellsData.length
        };

        logger.debug(`API /cells_in_bounds END - Found ${responseData.count} cells with binned stats for bounds`);
        return json(responseData);

    } catch (err: any) {
        if (err.status && err.body) {
             throw err; // Re-throw SvelteKit HTTP errors
        }
        logger.error(`API /cells_in_bounds Unhandled error`, { error: err.message, stack: err.stack });
        throw error(500, 'An unexpected server error occurred.');
    }
};