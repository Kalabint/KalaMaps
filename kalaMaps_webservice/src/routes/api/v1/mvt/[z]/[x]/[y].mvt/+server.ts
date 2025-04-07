import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import pg from 'pg';
import { dbConfig, mvtConfig } from '$lib/config';
import { logger } from '$lib/logger';

// Initialize connection pool
const pool = new pg.Pool(dbConfig);

interface AuthResult {
    authorized: boolean;
    reason?: string;
    userId?: number;
    allowedDeviceIds?: number[];
}

async function authenticateAndAuthorize(event: RequestEvent): Promise<AuthResult> {
    // For now, just validate device_ids are present
    const deviceIdsStr = event.url.searchParams.get('device_ids');
    if (!deviceIdsStr) {
        return { authorized: false, reason: 'Missing device_ids parameter' };
    }

    const deviceIds = deviceIdsStr
        .split(',')
        .map(id => parseInt(id.trim()))
        .filter(id => !isNaN(id));

    if (deviceIds.length === 0) {
        return { authorized: false, reason: 'Invalid device_ids format' };
    }

    // TODO: Implement actual Traccar session validation
    return { 
        authorized: true,
        allowedDeviceIds: deviceIds 
    };
}

export async function GET(event: RequestEvent) {
    const { params, url } = event;

    // --- 1. Authentication & Authorization ---
    const authResult = await authenticateAndAuthorize(event);
    if (!authResult.authorized) {
        throw error(401, authResult.reason || 'Unauthorized');
    }

    // --- 2. Extract and Validate Parameters ---
    const z = parseInt(params.z!);
    const x = parseInt(params.x!);
    const y = parseInt(params.y!.replace('.mvt', ''));

    if (isNaN(z) || isNaN(x) || isNaN(y)) {
        throw error(400, 'Invalid tile coordinates');
    }

    // --- 3. Extract Time Range Parameters ---
    const now = new Date();
    const defaultStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    
    const t_start = url.searchParams.get('t_start') 
        ? new Date(url.searchParams.get('t_start')!)
        : defaultStart;
    
    const t_end = url.searchParams.get('t_end')
        ? new Date(url.searchParams.get('t_end')!)
        : now;

    // --- 4. Generate MVT ---
    const query = `
        WITH zoom_table_mapping AS (
            SELECT 'kalaMaps_256m_128min' as source_table
            /* Future dynamic selection based on zoom:
            SELECT 
                CASE 
                    WHEN $1 <= 5 THEN 'kalaMaps_8192m_2048min'
                    WHEN $1 <= 8 THEN 'kalaMaps_1024m_512min'
                    WHEN $1 <= 10 THEN 'kalaMaps_512m_256min'
                    WHEN $1 <= 12 THEN 'kalaMaps_256m_128min'
                    WHEN $1 <= 13 THEN 'kalaMaps_128m_64min'
                    WHEN $1 <= 14 THEN 'kalaMaps_64m_64min'
                    WHEN $1 <= 15 THEN 'kalaMaps_32m_64min'
                    WHEN $1 <= 16 THEN 'kalaMaps_16m_64min'
                    WHEN $1 <= 17 THEN 'kalaMaps_8m_64min'
                    ELSE 'tc_positions'
                END as source_table
            */
        ),
        tile_bounds AS (
            SELECT 
                ST_TileEnvelope($1, $2, $3, 4326) as bbox_4326,
                ST_TileEnvelope($1, $2, $3) as bbox_3857
        )
        SELECT ST_AsMVT(mvtgeom.*, 'base_features', ${mvtConfig.extent}) as mvt
        FROM (
            SELECT 
                ST_AsMVTGeom(
                    ST_Transform(p.geom, 3857),
                    tile_bounds.bbox_3857,
                    ${mvtConfig.extent},
                    ${mvtConfig.buffer},
                    ${mvtConfig.clip}
                ) as geom,
                p.deviceid,
                p.fixtime as timestamp,
                p.speed,
                p.course as direction
            FROM 
                zoom_table_mapping z,
                tile_bounds,
                "kalaMaps_256m_128min" p
            WHERE 
                p.deviceid = ANY($4)
                AND p.fixtime BETWEEN $5 AND $6
                AND p.geom && tile_bounds.bbox_4326
        ) mvtgeom;
    `;

    try {
        const client = await pool.connect();
        try {
            const result = await client.query(query, [
                z, x, y,
                authResult.allowedDeviceIds,
                t_start.toISOString(),
                t_end.toISOString()
            ]);

            // If no data, return 204 No Content
            if (!result.rows[0].mvt) {
                return new Response(null, { status: 204 });
            }

            // Return MVT with appropriate headers
            return new Response(result.rows[0].mvt, {
                status: 200,
                headers: {
                    'Content-Type': 'application/x-protobuf',
                    'Content-Encoding': 'gzip',
                    'Cache-Control': 'public, max-age=3600',
                    'X-KalaMaps-Source': 'kalaMaps_256m_128min'
                }
            });
        } finally {
            client.release();
        }
    } catch (err) {
        logger.error('MVT Generation Error:', err);
        throw error(500, 'Failed to generate map tile');
    }
} 