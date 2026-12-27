/**
 * The SQL of the hidden ends against a real database (KM_TEST_THROWAWAY_DB=1 with
 * POSTGRES_HOST, _PORT, _USER, _PASSWORD and a KM_DB of its own, km_positions from
 * loader/schema.sql and km_pruned from pruner/schema.sql in it, all left to the caller to drop).
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { kmQuery, queryTripStats } from '../../../src/lib/server/storage/kalamapsDb';
import { sharedPlaces } from '../../../src/lib/server/storage/places';
import { inCircles, visibleWindow, type Circle } from '../../../src/lib/shared/shareRules';

const run =
	process.env.KM_TEST_THROWAWAY_DB === '1' && /^kmi_/.test(process.env.KM_DB ?? '')
		? describe
		: describe.skip;

// Invented: a way north from (10, 20) in steps of about 111 m.
const lat = (steps: number) => 10 + steps * 0.001;
const home = { lat: lat(0), lng: 20 };

run('hidden ends in the database', () => {
	let user = 0;
	let t0 = 0;
	const at = (s: number) => new Date(t0 + s * 1000);
	let id = 0;

	const pruned = (s: number, steps: number, knots = 20, accuracy: number | null = null) =>
		kmQuery(
			`INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, accuracy, d_log2)
			 VALUES ('s', $1, 1, $2, ST_SetSRID(ST_MakePoint(20, $3), 4326), $4, $5, 0)`,
			[++id, at(s).toISOString(), lat(steps), knots, accuracy]
		);
	const raw = (s: number, steps: number, knots = 20) =>
		kmQuery(
			`INSERT INTO km_positions (server_id, id, deviceid, fixtime, lat, lon, speed)
			 VALUES ('s', $1, 1, $2, $3, 20, $4)`,
			[++id, at(s).toISOString(), lat(steps), knots]
		);
	const place = async (name: string, steps: number) =>
		kmQuery(
			`INSERT INTO km_places (user_id, name, icon, lat, lon, radius_m)
			 VALUES ($1, $2, 'home', $3, 20, 100)`,
			[user, name, lat(steps)]
		);

	beforeAll(async () => {
		await kmQuery('SELECT 1');
	}, 60_000);

	beforeEach(async () => {
		await kmQuery('TRUNCATE km_pruned, km_positions, km_places, km_users CASCADE');
		user = Number(
			(await kmQuery<{ id: string }>(`INSERT INTO km_users (username) VALUES ('a') RETURNING id`))
				.rows[0].id
		);
		t0 = Date.now() - 3_600_000;
	});

	it('reads the fixes before and after the window as ends, past rough ones', async () => {
		await pruned(-60, 0);
		await pruned(-30, 30, 20, 900);
		// The window: a bad first fix, then out and on.
		await pruned(0, 5);
		for (let i = 1; i <= 15; i++) await pruned(i * 10, i - 1);
		await raw(400, 25);

		const seen = await visibleWindow(kmQuery, 's', 1, at(0), at(150), false);
		const near = (steps: number) => inCircles({ lat: lat(steps), lng: 20 }, seen.around);
		expect(near(0)).toBe(true);
		expect(near(25)).toBe(true);
		expect(near(30)).toBe(false);
		expect(seen.from).not.toBeNull();
	});

	it('leaves the circles out of distance and top speed', async () => {
		for (const [i, steps] of [5, 6, 0, 7, 8].entries())
			await pruned(i * 10, steps, steps ? 20 : 80);
		const all = await queryTripStats('s', 1, at(0), at(100));
		const around: Circle[] = [{ ...home, m: 150 }];
		const cut = await queryTripStats('s', 1, at(0), at(100), around);
		expect(all!.distanceKm).toBeCloseTo(1.668, 2);
		// Only 5 to 6 and 7 to 8: the step to home and the one from it add nothing.
		expect(cut!.distanceKm).toBeCloseTo(0.222, 2);
		expect(cut!.maxKmh).toBeCloseTo(20 * 1.852, 5);
		// Numbers, not the text the driver makes of a numeric.
		expect(all!.durationS).toBe(40);
		expect(cut!.movingS).toBe(20);
		expect(await queryTripStats('s', 1, at(0), at(100), [{ ...home, m: 2000 }])).toBeNull();
	});

	const names = async (live: boolean, around: Circle[] = []) =>
		(await sharedPlaces(user, 's', 1, at(0), new Date(), live, around)).map((p) => p.name).sort();

	it('does not take a moving car of a live link for standing at a place', async () => {
		await place('Start', 0);
		await place('Passed', 20);
		await pruned(0, 0);
		await pruned(3000, 20);
		await raw(3010, 21);
		expect(await names(true)).toEqual(['Start']);
		// A finished window ends where it ends.
		expect(await names(false)).toEqual(['Passed', 'Start']);
	});

	it('names where a car of a live link stands, after five minutes and at rest', async () => {
		await place('There', 20);
		await pruned(0, 0);
		await pruned(3000, 20, 0);
		expect(await names(true)).toEqual(['There']);
		// Still reporting a driving speed: it has not stopped.
		await raw(3010, 20, 20);
		expect(await names(true)).toEqual([]);
		await raw(3020, 20, 0);
		expect(await names(true)).toEqual(['There']);
		// Stopped only just.
		await kmQuery('DELETE FROM km_pruned WHERE fixtime > $1', [at(10).toISOString()]);
		await pruned(3590, 20, 0);
		expect(await names(true)).toEqual([]);
	});

	it('takes the points where hidden ends are cut for no stop', async () => {
		await place('Cut in', 3);
		await place('Cut out', 17);
		for (let i = 0; i <= 20; i++) await pruned(i * 10, i);
		const around: Circle[] = [0, 20].map((steps) => ({ lat: lat(steps), lng: 20, m: 150 }));
		const drive = async (hidden: Circle[]) =>
			(await sharedPlaces(user, 's', 1, at(30), at(170), false, hidden)).map((p) => p.name).sort();
		expect(await drive(around)).toEqual([]);
		expect(await drive([])).toEqual(['Cut in', 'Cut out']);
		// A live link's last point still counts while the car stands there.
		await kmQuery('DELETE FROM km_pruned WHERE fixtime > $1', [at(170).toISOString()]);
		await kmQuery('UPDATE km_pruned SET speed = 0 WHERE fixtime = $1', [at(170).toISOString()]);
		const live = await sharedPlaces(user, 's', 1, at(30), new Date(), true, around.slice(0, 1));
		expect(live.map((p) => p.name)).toEqual(['Cut out']);
	});

	it('names nothing for a stop in a circle', async () => {
		await place('Start', 0);
		await pruned(0, 0, 0);
		await pruned(600, 0, 0);
		await pruned(700, 20);
		expect(await names(false, [{ ...home, m: 150 }])).toEqual([]);
		expect(await names(false)).toEqual(['Start']);
	});
});
