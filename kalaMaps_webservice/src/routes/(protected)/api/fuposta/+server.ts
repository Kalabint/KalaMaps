import { json, error, type RequestEvent } from '@sveltejs/kit';
// import { Pool } from 'pg'; // Remove named import
import pg from 'pg'; // Use default import
import type { Pool as PgPoolType } from 'pg'; // Import Pool type separately
const { Pool } = pg; // Destructure Pool value
import { latLngToCell } from 'h3-js';
import { dbConfig } from '$lib/config';
import { logger } from '$lib/logger';

// Initialize connection pool
let pool: PgPoolType; // Use the imported type PgPoolType
function getPool() {
	if (!pool) {
		pool = new Pool(dbConfig); // Use Pool value (constructor)
		pool.on('error', (err: Error) => {
			// Keep : Error type annotation
			logger.error('PostgreSQL pool error', { error: err });
			// Attempt to reconnect or handle error appropriately
			// For now, we just log it. A more robust app might exit or retry.
		});
	}
	return pool;
}

const KNOTS_TO_KMH = 1.852;
const DEFAULT_H3_RESOLUTION = 11;

// Pick the 45°-wide direction bin whose midpoint is *closest* to the given course.
// This mirrors the Python implementation (bin_courses) and avoids order-bias:
//   0-90   (mid 45)
//   45-135 (mid 90)
//   90-180 (mid 135)
//   135-225 (mid 180)
//   180-270 (mid 225)
//   225-315 (mid 270)
//   270-360 (mid 315)
//   315-45  (mid 0 / 360) – wrap-around
function getDirectionBin(course: number | null): string {
	if (course === null || isNaN(course)) return '0-360';
	// Ensure 0 ≤ course < 360
	const deg = ((course % 360) + 360) % 360;

	// Define bins with their midpoints for quick closest-distance lookup
	const bins: { label: string; start: number; end: number; mid: number }[] = [
		{ label: '0-90', start: 0, end: 90, mid: 45 },
		{ label: '45-135', start: 45, end: 135, mid: 90 },
		{ label: '90-180', start: 90, end: 180, mid: 135 },
		{ label: '135-225', start: 135, end: 225, mid: 180 },
		{ label: '180-270', start: 180, end: 270, mid: 225 },
		{ label: '225-315', start: 225, end: 315, mid: 270 },
		{ label: '270-360', start: 270, end: 360, mid: 315 },
		{ label: '315-45', start: 315, end: 405, mid: 360 } // 360 treated as wrap-around
	];

	// Find bin that actually covers the angle (allowing overlap up to 45°)
	// and minimize angular distance to its midpoint.
	let best = bins[0];
	let bestDist = 360;
	for (const b of bins) {
		const inRange = deg >= b.start % 360 && deg < b.end % 360 || (b.end > 360 && (deg >= b.start || deg < b.end - 360));
		if (!inRange) continue;
		const d = Math.min(Math.abs(deg - b.mid), 360 - Math.abs(deg - b.mid));
		if (d < bestDist) {
			best = b;
			bestDist = d;
		}
	}
	return best.label;
}

/**
 * GET /protected/api/fuposta
 * Replicates the core logic of the fuposta.py API.
 * Takes lat/lon, finds H3 cell, queries tc_positions for that cell,
 * and returns basic stats/data.
 */
export const GET = async (event: RequestEvent) => {
	const { url } = event;
	const reqId = Math.random().toString(36).substring(2, 8);
	logger.debug(`API /fuposta START [${reqId}]`);

	// --- 1. Get and Validate Parameters ---
	const latStr = url.searchParams.get('lat');
	const lonStr = url.searchParams.get('lon');
	const courseStr = url.searchParams.get('course'); // optional
	const h3Resolution = DEFAULT_H3_RESOLUTION; // Use default for now

	if (!latStr || !lonStr) {
		logger.warn(`API /fuposta [${reqId}]: Missing lat/lon parameters.`);
		throw error(400, 'Missing required parameters: lat and lon');
	}

	const lat = parseFloat(latStr);
	const lon = parseFloat(lonStr);
	const courseParam: number | null = courseStr !== null ? Number(courseStr) : null;

	if (courseParam !== null && (isNaN(courseParam) || courseParam < 0 || courseParam >= 360)) {
		logger.warn(`API /fuposta [${reqId}]: Invalid course parameter.`, { courseParam });
		throw error(400, 'Invalid course parameter');
	}

	if (isNaN(lat) || isNaN(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
		logger.warn(`API /fuposta [${reqId}]: Invalid lat/lon parameters.`, { lat, lon });
		throw error(400, 'Invalid lat/lon parameters');
	}

	// --- 2. Calculate H3 Index ---
	let h3Index: string;
	try {
		// Use named import function directly
		h3Index = latLngToCell(lat, lon, h3Resolution);
	} catch (h3Error: any) {
		logger.error(`API /fuposta [${reqId}]: Error calculating H3 index.`, {
			lat,
			lon,
			h3Resolution,
			error: h3Error.message
		});
		throw error(500, 'Error calculating spatial index');
	}
	logger.debug(`API /fuposta [${reqId}]: Calculated H3 index.`, {
		lat,
		lon,
		h3Resolution,
		h3Index
	});

	// --- 3. Query Database ---
	// Assuming a structure similar to fuposta.py where kalaMaps_h3_indexes links h3 cells to tc_positions
	// IMPORTANT: Adjust table/column names ("kalaMaps_h3_indexes", "h3_11", "tc_position_id", "tc_positions", "speed", "course") if they differ!
	const query = `
        SELECT
            pos.speed,
            pos.course
        FROM public."kalaMaps_h3_indexes" h3idx
        JOIN public."tc_positions" pos ON h3idx.tc_position_id = pos.id
        WHERE h3idx.h3_${h3Resolution} = $1;
    `;

	let queryResult;
	const client = await getPool().connect();
	const dbStartTime = Date.now();
	try {
		logger.debug(`API /fuposta [${reqId}]: Executing DB query.`, { h3Index });
		queryResult = await client.query(query, [h3Index]);
	} catch (dbError: any) {
		logger.error(`API /fuposta [${reqId}]: Database query error.`, {
			error: dbError.message,
			code: dbError.code,
			query: query.substring(0, 200), // Log query snippet
			h3Index
		});
		throw error(500, 'Database error fetching position data');
	} finally {
		client.release();
		const dbDuration = Date.now() - dbStartTime;
		logger.debug(`API /fuposta [${reqId}]: DB query finished.`, {
			durationMs: dbDuration,
			rowCount: queryResult?.rowCount ?? 0
		});
	}

	// --- 4. Process Results ---
	if (queryResult.rows.length === 0) {
		logger.debug(`API /fuposta [${reqId}]: No position data found for H3 index.`, { h3Index });
		// Return 404 consistent with Python API logic when no data found
		return json({ error: `No position data available for H3 index ${h3Index}` }, { status: 404 });
	}

	const speedsKmh: number[] = [];
	const courses: (number | null)[] = [];
	const requestedBin = getDirectionBin(courseParam);

	for (const row of queryResult.rows) {
		const rowCourse: number | null = row.course !== null && row.course !== undefined ? Number(row.course) : null;
		// When client supplied a course, keep only rows that fall into the same bin
		if (courseParam !== null && getDirectionBin(rowCourse) !== requestedBin) {
			continue;
		}

		if (row.speed !== null && row.speed !== undefined) {
			speedsKmh.push(Number(row.speed) * KNOTS_TO_KMH);
		}
		courses.push(rowCourse);
	}

	// --- 5. Return Data with Basic Stats ---
	// TODO: Implement full statistics calculation here later
	const responseData = {
		h3Index: h3Index,
		h3Resolution: h3Resolution,
		requestedLat: lat,
		requestedLon: lon,
		dataCount: speedsKmh.length, // reflect post-filtering count
		// speedsKmh: speedsKmh, // Optional: Remove raw data if not needed by client
		// courses: courses,   // Optional: Remove raw data if not needed by client
		// Add a basic statistics object
		statistics: {
			count: speedsKmh.length // Example stat
			// Add other calculated stats here later (avg_speed, etc.)
		}
	};

	logger.debug(`API /fuposta [${reqId}]: Returning data.`, {
		h3Index,
		count: responseData.dataCount
	}); // Updated log message
	return json(responseData);
};
