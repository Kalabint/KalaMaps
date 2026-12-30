/**
 * km_user_places and km_dismissed_places. Every statement is bound to one user
 * id: a place belongs to the person who named or dismissed it.
 */
import { MIN_TRIP_EXTENT_M, STOP_S } from '$lib/shared/trips';
import {
	PLACES_MAX,
	type Circle,
	type DismissedPlace,
	type NamedPlace,
	type PlaceInput
} from '$lib/utils/places';
import { kmQuery, kmQueryLong, kmTransaction } from './kalamapsDb';
import { MOVING_KMH } from './pulse';

const COLS = `id::int AS id, name, icon, lat, lon, radius_m AS "radiusM"`;

export async function listPlaces(userId: number): Promise<NamedPlace[]> {
	const r = await kmQuery<NamedPlace>(
		`SELECT ${COLS} FROM km_user_places WHERE user_id = $1 ORDER BY name, id`,
		[userId]
	);
	return r.rows;
}

/** Inserts one row; null when the user already has PLACES_MAX rows in the table. */
async function insertCapped<R extends object>(
	table: 'km_user_places' | 'km_dismissed_places',
	userId: number,
	row: Record<string, unknown>,
	returning: string
): Promise<R | null> {
	const columns = ['user_id', ...Object.keys(row)];
	return kmTransaction(async (client) => {
		// The account row is the lock, so that parallel requests cannot pass the count together.
		await client.query('SELECT 1 FROM km_users WHERE id = $1 FOR UPDATE', [userId]);
		const n = await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1`, [
			userId
		]);
		if (n.rows[0].n >= PLACES_MAX) return null;
		const r = await client.query<R>(
			`INSERT INTO ${table} (${columns.join(', ')})
			 VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING ${returning}`,
			[userId, ...Object.values(row)]
		);
		return r.rows[0];
	});
}

/** null when the user already has PLACES_MAX places. */
export function createPlace(userId: number, p: PlaceInput): Promise<NamedPlace | null> {
	const { name, icon, lat, lon, radiusM } = p;
	return insertCapped('km_user_places', userId, { name, icon, lat, lon, radius_m: radiusM }, COLS);
}

const DISMISSED_COLS = `id::int AS id, lat, lon, radius_m AS "radiusM"`;

export async function listDismissed(userId: number): Promise<DismissedPlace[]> {
	const r = await kmQuery<DismissedPlace>(
		`SELECT ${DISMISSED_COLS} FROM km_dismissed_places WHERE user_id = $1 ORDER BY id`,
		[userId]
	);
	return r.rows;
}

/** null when the user has already dismissed PLACES_MAX places. */
export function dismissPlace(userId: number, c: Circle): Promise<DismissedPlace | null> {
	return insertCapped(
		'km_dismissed_places',
		userId,
		{ lat: c.lat, lon: c.lon, radius_m: c.radiusM },
		DISMISSED_COLS
	);
}

export async function deleteDismissed(userId: number, id: number): Promise<boolean> {
	const r = await kmQuery('DELETE FROM km_dismissed_places WHERE user_id = $1 AND id = $2', [
		userId,
		id
	]);
	return !!r.rowCount;
}

/** null when the user has no place of this id. */
export async function updatePlace(
	userId: number,
	id: number,
	p: PlaceInput
): Promise<NamedPlace | null> {
	const r = await kmQuery<NamedPlace>(
		`UPDATE km_user_places SET name = $3, icon = $4, lat = $5, lon = $6, radius_m = $7
		  WHERE user_id = $1 AND id = $2 RETURNING ${COLS}`,
		[userId, id, p.name, p.icon, p.lat, p.lon, p.radiusM]
	);
	return r.rows[0] ?? null;
}

export async function deletePlace(userId: number, id: number): Promise<boolean> {
	const r = await kmQuery('DELETE FROM km_user_places WHERE user_id = $1 AND id = $2', [
		userId,
		id
	]);
	return !!r.rowCount;
}

/**
 * The user's places where the track of a window starts, ends or rests: a share
 * link names these only, so that it tells nothing of a place its track did not
 * stop at. A rest is STOP_S without moving on. In a live window ($8, the newest
 * instant a standstill can have begun; else NULL) the newest point ends nothing
 * unless the car is still there: it may only be driving past.
 */
export const SHARED_PLACES_SQL = `
	WITH seq AS (
		SELECT geom, fixtime, lead(fixtime) OVER w AS next_ft, lead(geom) OVER w AS next_geom,
		       lag(fixtime) OVER w AS prev_ft
		FROM km_pruned
		WHERE server_id = $2 AND deviceid = $3 AND fixtime >= $4 AND fixtime <= $5
		  AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
		WINDOW w AS (ORDER BY fixtime)
	), newest AS (
		SELECT geom, speed * 1.852 AS kmh FROM (
			(SELECT fixtime, ST_SetSRID(ST_MakePoint(lon, lat), 4326) AS geom, speed
			   FROM km_positions
			  WHERE server_id = $2 AND deviceid = $3 AND is_spike IS NOT TRUE
			    AND NOT (lat = 0 AND lon = 0)
			  ORDER BY fixtime DESC LIMIT 1)
			UNION ALL
			(SELECT fixtime, geom, speed FROM km_pruned
			  WHERE server_id = $2 AND deviceid = $3 AND NOT (ST_X(geom) = 0 AND ST_Y(geom) = 0)
			  ORDER BY fixtime DESC LIMIT 1)
		) f
		ORDER BY fixtime DESC LIMIT 1
	), rest AS MATERIALIZED (
		SELECT geom FROM seq
		WHERE prev_ft IS NULL
		   OR (next_ft IS NULL AND ($8::timestamptz IS NULL
		       OR (fixtime <= $8::timestamptz
		       AND EXISTS (SELECT 1 FROM newest n WHERE ST_DistanceSphere(n.geom, seq.geom) <= $7
		                    AND (n.kmh IS NULL OR n.kmh < $9)))))
		   OR (next_ft - fixtime >= make_interval(secs => $6)
		       AND ST_DistanceSphere(geom, next_geom) <= $7)
	)
	SELECT ${COLS} FROM km_user_places p
	WHERE p.user_id = $1 AND EXISTS (
		SELECT 1 FROM rest
		-- The latitude first: a long list against many rests would else measure them all.
		WHERE abs(ST_Y(rest.geom) - p.lat) * 111000 <= p.radius_m
		  AND ST_DistanceSphere(rest.geom, ST_SetSRID(ST_MakePoint(p.lon, p.lat), 4326)) <= p.radius_m
	)`;

export async function sharedPlaces(
	userId: number,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	live: boolean
): Promise<NamedPlace[]> {
	const r = await kmQueryLong<NamedPlace>(SHARED_PLACES_SQL, [
		userId,
		serverId,
		deviceId,
		from.toISOString(),
		to.toISOString(),
		STOP_S,
		MIN_TRIP_EXTENT_M,
		live ? new Date(Date.now() - STOP_S * 1000).toISOString() : null,
		MOVING_KMH
	]);
	return r.rows;
}
