import { json, error, type RequestEvent } from '@sveltejs/kit';
import pg from 'pg'; 
import type { Pool as PgPoolType } from 'pg'; 
const { Pool } = pg;
import { dbConfig } from '$lib/config';
import { logger } from '$lib/logger';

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

// --- Types ---
interface H3StatBin {
    num_points: number;
    average_speed: number | null;
    // Add other relevant fields from kalaMaps_h3_Stats if needed by client
    [key: string]: number | null | string; // Allow for direction_bin etc.
}
interface H3CellWithBins {
    h3Index: string; // This will be the fine-resolution index
    bins: Record<string, H3StatBin>;
}
// --- End Types ---

// Fixed Tile Resolution for client requests
const TILE_RESOLUTION_LEVEL = 8;
const TILE_RESOLUTION_COLUMN = `h3_${TILE_RESOLUTION_LEVEL}`;

// --- API Endpoint Logic (POST Handler) ---

export const POST = async ({ request }: RequestEvent) => {
    logger.debug(`API POST /api/h3-tile-data START`);

    let requestData: { tileIds?: string[]; dataResolution?: number };
    try {
        requestData = await request.json();
    } catch (e) {
        logger.warn('Failed to parse request JSON body');
        throw error(400, 'Invalid JSON body');
    }

    const { tileIds, dataResolution } = requestData;

    if (!tileIds || !Array.isArray(tileIds) || tileIds.length === 0) {
        throw error(400, 'Missing or invalid \'tileIds\' array in request body');
    }
    if (dataResolution === undefined || typeof dataResolution !== 'number' || ![3, 5, 6, 8, 9, 10, 11, 13].includes(dataResolution)) {
        throw error(400, 'Missing or invalid \'dataResolution\' number in request body. Supported: 3, 5, 6, 8, 9, 10, 11, 13');
    }

    const dataResolutionColumn = `h3_${dataResolution}`;
    const tileResolutionColumn = `h3_${TILE_RESOLUTION_LEVEL}`;

    // --- Query Database --- 
    let resultCellData: H3CellWithBins[] = [];
    const client = await getPool().connect();
    try {
        // Use CTE to find distinct target resolution indexes within the requested coarse tiles
        // then join with the stats table.
        // Use safe identifier quoting for dynamic column names (though input is validated).
        const query = `
            WITH TargetIndexes AS (
                SELECT DISTINCT idx."${dataResolutionColumn}" as target_h3_index
                FROM public."kalaMaps_h3_indexes" idx
                WHERE idx."${tileResolutionColumn}" = ANY($1::text[]) 
            )
            SELECT
                s.h3_index, 
                s.direction_bin,
                s.num_points, 
                s.average_speed,
                s.max_speed, -- Add other fields as needed
                s.min_speed  -- Add other fields as needed
                -- Add all columns from KalaMapsH3Stats needed by the client
            FROM
                public."kalaMaps_h3_Stats" s
            JOIN
                TargetIndexes ti ON s.h3_index = ti.target_h3_index
            WHERE 
                s.device_id = 'ALL_DEVICES' -- Assuming we want aggregated stats for visualization
        `;
        
        // Ensure parameters are passed correctly
        const queryParams = [tileIds]; 

        logger.debug('Executing DB query for H3 tile data', { tileCount: tileIds.length, dataResolution });
        const queryResult = await client.query(query, queryParams);
        logger.debug(`DB query returned ${queryResult.rowCount} rows`);

        // Group results by the fine h3_index
        const groupedData = new Map<string, { bins: Record<string, H3StatBin> }>();
        
        for (const row of queryResult.rows) {
            const fineH3Index = row.h3_index;
            const bin = row.direction_bin;

            if (!groupedData.has(fineH3Index)) {
                groupedData.set(fineH3Index, { bins: {} });
            }

            const cellData = groupedData.get(fineH3Index)!;
            // Map all needed fields from row to H3StatBin
            cellData.bins[bin] = {
                num_points: Number(row.num_points ?? 0),
                average_speed: row.average_speed !== null ? Number(row.average_speed) : null,
                max_speed: row.max_speed !== null ? Number(row.max_speed) : null,
                min_speed: row.min_speed !== null ? Number(row.min_speed) : null,
                // ... map other fields ...
            };
        }

        // Convert grouped data map to the response array format
        resultCellData = Array.from(groupedData.entries()).map(([h3Index, data]) => ({ 
            h3Index: h3Index, // This is the fine-resolution index
            bins: data.bins
        }));

    } catch (dbError: any) {
        logger.error(`Database query error for H3 tile data`, { 
            error: dbError.message,
            tileCount: tileIds.length,
            dataResolution 
        });
        throw error(500, 'Database error retrieving H3 tile statistics'); 
    } finally {
        client.release();
    }

    // --- Response ---
    const responseData = {
        cells: resultCellData
    };

    logger.debug(`API POST /api/h3-tile-data END - Returning ${resultCellData.length} fine H3 cells with data`);
    return json(responseData);
};
