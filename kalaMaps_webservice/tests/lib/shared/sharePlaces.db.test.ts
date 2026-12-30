/**
 * The SQL behind a share link's place names and totals against a real database (KM_TEST_THROWAWAY_DB=1 with
 * POSTGRES_HOST, _PORT, _USER, _PASSWORD and a KM_DB of its own, km_positions from
 * loader/schema.sql and km_pruned from pruner/schema.sql in it, all left to the caller to drop).
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { kmQuery, queryTripStats } from '../../../src/lib/server/storage/kalamapsDb';
import { sharedPlaces } from '../../../src/lib/server/storage/places';

const run =
	process.env.KM_TEST_THROWAWAY_DB === '1' && /^kmi_/.test(process.env.KM_DB ?? '')
		? describe
		: describe.skip;

// Invented, around (10, 20): metres north and east of it.
const M = 111_195;
const spot = (north: number, east = 0) => ({
	lat: 10 + north / M,
	lng: 20 + east / (M * Math.cos((10 * Math.PI) / 180))
});
const home = spot(0);

run('a share link in the database', () => {
	let user = 0;
	let t0 = 0;
	const at = (s: number) => new Date(t0 + s * 1000);
	let id = 0;

	const pruned = (s: number, p: { lat: number; lng: number }, knots = 20) =>
		kmQuery(
			`INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, d_log2)
			 VALUES ('s', $1, 1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326), $5, 0)`,
			[++id, at(s).toISOString(), p.lng, p.lat, knots]
		);
	const raw = (s: number, p: { lat: number; lng: number }, knots = 20) =>
		kmQuery(
			`INSERT INTO km_positions (server_id, id, deviceid, fixtime, lat, lon, speed, is_spike)
			 VALUES ('s', $1, 1, $2, $3, $4, $5, false)`,
			[++id, at(s).toISOString(), p.lat, p.lng, knots]
		);
	const place = async (name: string, p: { lat: number; lng: number }) =>
		kmQuery(
			`INSERT INTO km_user_places (user_id, name, icon, lat, lon, radius_m)
			 VALUES ($1, $2, 'home', $3, $4, 100)`,
			[user, name, p.lat, p.lng]
		);

	beforeAll(async () => {
		await kmQuery('SELECT 1');
	}, 60_000);

	beforeEach(async () => {
		await kmQuery('TRUNCATE km_pruned, km_positions, km_user_places, km_users CASCADE');
		user = Number(
			(await kmQuery<{ id: string }>(`INSERT INTO km_users (username) VALUES ('a') RETURNING id`))
				.rows[0].id
		);
		t0 = Date.now() - 3_600_000;
	});

	it('answers the durations of a window’s totals as numbers', async () => {
		for (const [i, n] of [0, 100, 200].entries()) await pruned(i * 10, spot(n));
		const totals = await queryTripStats('s', 1, at(0), at(100));
		expect(totals).toMatchObject({ durationS: 20, movingS: 20 });
		expect(totals!.distanceKm).toBeCloseTo(0.2, 2);
	});

	const names = async (live: boolean) =>
		(await sharedPlaces(user, 's', 1, at(0), new Date(), live)).map((p) => p.name).sort();

	it('does not take a moving car of a live link for standing at a place', async () => {
		await place('Start', home);
		await place('Passed', spot(2000));
		await pruned(0, home);
		await pruned(3000, spot(2000));
		await raw(3010, spot(2100));
		expect(await names(true)).toEqual(['Start']);
		// A finished window ends where it ends.
		expect(await names(false)).toEqual(['Passed', 'Start']);
	});

	it('names where a car of a live link stands, after five minutes and at rest', async () => {
		await place('There', spot(2000));
		await pruned(0, home);
		await pruned(3000, spot(2000), 0);
		expect(await names(true)).toEqual(['There']);
		// Still reporting a driving speed: it has not stopped.
		await raw(3010, spot(2000), 20);
		expect(await names(true)).toEqual([]);
		await raw(3020, spot(2000), 0);
		expect(await names(true)).toEqual(['There']);
		// Stopped only just.
		await kmQuery('DELETE FROM km_pruned WHERE fixtime > $1', [at(10).toISOString()]);
		await pruned(3590, spot(2000), 0);
		expect(await names(true)).toEqual([]);
	});
});
