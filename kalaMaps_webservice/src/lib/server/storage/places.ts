/**
 * km_places. Every statement is bound to one user id: a place belongs to the
 * person who named it.
 */
import { circleParams, inCirclesSql, type Circle } from '$lib/shared/shareRules';
import { MIN_TRIP_EXTENT_M, STOP_S } from '$lib/shared/trips';
import { PLACES_MAX, type NamedPlace, type PlaceInput } from '$lib/utils/places';
import { kmQuery, kmQueryLong, kmTransaction } from './kalamapsDb';
import { MOVING_KMH } from './pulse';

const COLS = `id::int AS id, name, icon, lat, lon, radius_m AS "radiusM"`;

export async function listPlaces(userId: number): Promise<NamedPlace[]> {
	const r = await kmQuery<NamedPlace>(
		`SELECT ${COLS} FROM km_places WHERE user_id = $1 ORDER BY name, id`,
		[userId]
	);
	return r.rows;
}

/** null when the user already has PLACES_MAX places. */
export async function createPlace(userId: number, p: PlaceInput): Promise<NamedPlace | null> {
	return kmTransaction(async (client) => {
		// The account row is the lock, so that parallel requests cannot pass the count together.
		await client.query('SELECT 1 FROM km_users WHERE id = $1 FOR UPDATE', [userId]);
		const n = await client.query('SELECT count(*)::int AS n FROM km_places WHERE user_id = $1', [
			userId
		]);
		if (n.rows[0].n >= PLACES_MAX) return null;
		const r = await client.query<NamedPlace>(
			`INSERT INTO km_places (user_id, name, icon, lat, lon, radius_m)
			 VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLS}`,
			[userId, p.name, p.icon, p.lat, p.lon, p.radiusM]
		);
		return r.rows[0];
	});
}

/** null when the user has no place of this id. */
export async function updatePlace(
	userId: number,
	id: number,
	p: PlaceInput
): Promise<NamedPlace | null> {
	// A moved or resized place starts its message rules over: where a device was said
	// to be means nothing for the new circle.
	const r = await kmQuery<NamedPlace>(
		`WITH rearmed AS (
			UPDATE km_msg_rules SET state = NULL, armed_at = now()
			 WHERE place_id = $2 AND EXISTS (SELECT 1 FROM km_places WHERE id = $2 AND user_id = $1
			       AND (lat, lon, radius_m) IS DISTINCT FROM ($5::float8, $6::float8, $7::int))
		)
		UPDATE km_places SET name = $3, icon = $4, lat = $5, lon = $6, radius_m = $7
		  WHERE user_id = $1 AND id = $2 RETURNING ${COLS}`,
		[userId, id, p.name, p.icon, p.lat, p.lon, p.radiusM]
	);
	return r.rows[0] ?? null;
}

export async function deletePlace(userId: number, id: number): Promise<boolean> {
	const r = await kmQuery('DELETE FROM km_places WHERE user_id = $1 AND id = $2', [userId, id]);
	return !!r.rowCount;
}

/**
 * The user's places where the track of a window starts, ends or rests: a share
 * link names these only, so that it tells nothing of a place its track did not
 * stop at. A rest is STOP_S without moving on. With hidden ends ($8 not empty) the
 * window's first and last point are where the track was cut, which the car drives
 * past: the first names nothing, a last one only of a live window. In a live window ($11, the newest
 * instant a standstill can have begun; else NULL) the newest point ends nothing
 * unless the car is still there: it may only be driving past. A stop in a circle
 * of a hidden end ($8 to $10) names nothing.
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
		WHERE ((prev_ft IS NULL AND cardinality($8::float8[]) = 0)
		   OR (next_ft IS NULL AND (($11::timestamptz IS NULL AND cardinality($8::float8[]) = 0)
		       OR (fixtime <= $11::timestamptz
		       AND EXISTS (SELECT 1 FROM newest n WHERE ST_DistanceSphere(n.geom, seq.geom) <= $7
		                    AND (n.kmh IS NULL OR n.kmh < $12)))))
		   OR (next_ft - fixtime >= make_interval(secs => $6)
		       AND ST_DistanceSphere(geom, next_geom) <= $7))
		  AND NOT ${inCirclesSql('geom', 8)}
	)
	SELECT ${COLS} FROM km_places p
	WHERE p.user_id = $1 AND EXISTS (
		SELECT 1 FROM rest
		WHERE ST_DistanceSphere(rest.geom, ST_SetSRID(ST_MakePoint(p.lon, p.lat), 4326)) <= p.radius_m
	)`;

export async function sharedPlaces(
	userId: number,
	serverId: string,
	deviceId: number,
	from: Date,
	to: Date,
	live: boolean,
	around: readonly Circle[]
): Promise<NamedPlace[]> {
	const r = await kmQueryLong<NamedPlace>(SHARED_PLACES_SQL, [
		userId,
		serverId,
		deviceId,
		from.toISOString(),
		to.toISOString(),
		STOP_S,
		MIN_TRIP_EXTENT_M,
		...circleParams(around),
		live ? new Date(Date.now() - STOP_S * 1000).toISOString() : null,
		MOVING_KMH
	]);
	return r.rows;
}
