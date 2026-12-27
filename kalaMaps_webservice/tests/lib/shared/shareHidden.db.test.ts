/**
 * The SQL of the hidden ends against a real database (KM_TEST_THROWAWAY_DB=1 with
 * POSTGRES_HOST, _PORT, _USER, _PASSWORD and a KM_DB of its own, km_positions from
 * loader/schema.sql and km_pruned from pruner/schema.sql in it, all left to the caller to drop).
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { kmQuery, queryTripStats } from '../../../src/lib/server/storage/kalamapsDb';
import { sharedPlaces } from '../../../src/lib/server/storage/places';
import { makeShare, NOTHING_VISIBLE } from '../../../src/lib/server/shareMake';
import {
	areaOf,
	inCircles,
	visibleWindow,
	type Circle
} from '../../../src/lib/shared/shareRules';
import { metresBetween } from '../../../src/lib/picture/track';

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
/** `n` metres, 100 m apart, from `first` on. */
const steps = (n: number, first = 0, step = 100) =>
	Array.from({ length: n }, (_, i) => first + i * step);

run('hidden ends in the database', () => {
	let user = 0;
	let t0 = 0;
	const at = (s: number) => new Date(t0 + s * 1000);
	let id = 0;

	interface Extra {
		knots?: number | null;
		accuracy?: number | null;
	}
	const pruned = (s: number, p: { lat: number; lng: number }, extra: Extra = {}) =>
		kmQuery(
			`INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, accuracy, d_log2)
			 VALUES ('s', $1, 1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326), $5, $6, 0)`,
			[
				++id,
				at(s).toISOString(),
				p.lng,
				p.lat,
				extra.knots === undefined ? 20 : extra.knots,
				extra.accuracy ?? null
			]
		);
	const raw = (s: number, p: { lat: number; lng: number }, knots = 20, spike = false) =>
		kmQuery(
			`INSERT INTO km_positions (server_id, id, deviceid, fixtime, lat, lon, speed, is_spike)
			 VALUES ('s', $1, 1, $2, $3, $4, $5, $6)`,
			[++id, at(s).toISOString(), p.lat, p.lng, knots, spike]
		);
	const place = async (name: string, p: { lat: number; lng: number }) =>
		kmQuery(
			`INSERT INTO km_places (user_id, name, icon, lat, lon, radius_m)
			 VALUES ($1, $2, 'home', $3, $4, 100)`,
			[user, name, p.lat, p.lng]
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

	/** What a link over [0, until] is sent of the archive, as metres of each fix from home. */
	async function sent(live: boolean, until = 3000) {
		const seen = await visibleWindow(kmQuery, 's', 1, at(0), at(until), live);
		if (!seen.from) return [];
		const rows = (
			await kmQuery<{ lat: number; lng: number }>(
				`SELECT ST_Y(geom) AS lat, ST_X(geom) AS lng FROM km_pruned
				  WHERE fixtime >= $1 AND fixtime <= $2 ORDER BY fixtime`,
				[seen.from.toISOString(), (seen.to ?? at(until)).toISOString()]
			)
		).rows;
		return rows.filter((p) => !inCircles(p, seen.around));
	}
	const hidesHome = (shown: { lat: number; lng: number }[]) => {
		expect(shown.length).toBeGreaterThan(0);
		for (const p of shown) expect(metresBetween(home, p)).toBeGreaterThan(150);
	};
	/** A device that stood at home before the window, then these, 10 s apart. */
	const drive = async (norths: number[], from = 0) => {
		await pruned(-600, home, { knots: 0 });
		for (const [i, n] of norths.entries()) await pruned(from + i * 10, spot(n));
	};

	it('shows a tracker that sends no speed', async () => {
		await pruned(-600, home, { knots: null });
		for (const [i, n] of steps(20).entries()) await pruned(i * 10, spot(n), { knots: null });
		for (const live of [true, false]) hidesHome(await sent(live, 190));
	});

	it.each([
		['one bad position and the way back', [0, 0, 450, 0, 0, 0]],
		['a drift to 170 m and back', [0, 0, 170, 0, 170, 0, 0]]
	])('hides home after %s', async (_, start) => {
		await drive([...start, ...steps(20, 100)]);
		for (const live of [true, false]) hidesHome(await sent(live));
	});

	it('hides home when a round trip passes it in the middle', async () => {
		const out = steps(15, 100);
		// Far enough on for the two minutes before the silence that follows.
		await drive([0, ...out, ...[...out].reverse(), 0, ...steps(30, 100).map((n) => -n)]);
		const shown = await sent(false);
		hidesHome(shown);
		expect(shown.some((p) => p.lat > 10) && shown.some((p) => p.lat < 10)).toBe(true);
		for (const p of shown) expect(metresBetween(spot(-3000), p)).toBeGreaterThan(150);
	});

	it('hides home at both ends of a loop', async () => {
		const out = steps(15, 100);
		await drive([0, ...out, ...[...out].reverse(), 0]);
		await pruned(2000, home, { knots: 0 });
		hidesHome(await sent(false, 1000));
	});

	describe('a receiver that wakes up', () => {
		const wakeUp = async (before: { lat: number; lng: number } | null, first = 0) => {
			if (before) await pruned(-86_400, before, { knots: 0 });
			// A minute 450 m off, then at home, then away.
			for (const s of steps(6, first, 10)) await pruned(s, spot(450));
			for (const s of steps(5, first + 60, 10)) await pruned(s, home, { knots: 0 });
			for (const [i, n] of steps(60, 100).entries()) await pruned(first + 115 + i * 5, spot(n));
		};

		it.each([
			['after the tracker was off elsewhere', spot(2000, 3000)],
			['without any history', null]
		])('hides where it was in its first two minutes, %s', async (_, before) => {
			await wakeUp(before);
			for (const live of [true, false]) hidesHome(await sent(live));
		});

		it('counts the two minutes from its first fix, not from the window', async () => {
			await wakeUp(spot(2000, 3000), 900);
			hidesHome(await sent(true));
		});

		it('shows nothing until they are over', async () => {
			for (const [i, n] of steps(11, 0, 200).entries()) await pruned(i * 10, spot(n));
			expect(await sent(true)).toEqual([]);
			await pruned(130, spot(2600));
			expect((await sent(true)).length).toBe(1);
		});

		it('hides home when its fixes there are rough and the first sharp one is down the road', async () => {
			for (const before of [false, true]) {
				await kmQuery('TRUNCATE km_pruned');
				if (before) await pruned(-600, home, { knots: 0 });
				for (const s of steps(5, 0, 10))
					await pruned(s, spot(before ? 180 : 100), { accuracy: 200 });
				for (const [i, n] of steps(30, 1000).entries()) await pruned(50 + i * 5, spot(n));
				hidesHome(await sent(true));
			}
		});
	});

	/** A drive home whose last fix is bad, 500 m short; then the tracker is off. */
	const badArrival = async () => {
		for (const [i, n] of steps(20).entries()) await pruned(i * 10, spot(2000 - n));
		for (const s of steps(6, 200, 10)) await pruned(s, home, { knots: 0 });
		await pruned(260, spot(500, 400));
	};

	it('hides where it was in its last two minutes when the last fix is bad and then none', async () => {
		await pruned(-600, spot(2000), { knots: 0 });
		await badArrival();
		hidesHome(await sent(false, 260));
		// The same when it is next heard of elsewhere, long after.
		await pruned(4000, spot(6000, 6000));
		hidesHome(await sent(false, 260));
	});

	it('takes a fix within two minutes beyond an end for a receiver that was awake', async () => {
		// A link made on the road: the fix before is a minute back, the car 1 km on.
		await pruned(-60, spot(-1000));
		for (const [i, n] of steps(20).entries()) await pruned(i * 10, spot(n));
		const first = async () => (await visibleWindow(kmQuery, 's', 1, at(0), at(190), true)).from!;
		expect((await first()).getTime() - at(0).getTime()).toBeLessThan(60_000);
		await kmQuery('UPDATE km_pruned SET fixtime = $1 WHERE fixtime = $2', [
			at(-200).toISOString(),
			at(-60).toISOString()
		]);
		expect((await first()).getTime() - at(0).getTime()).toBeGreaterThan(120_000);
		// And past the end: the last two minutes are shown.
		await pruned(250, spot(2500));
		const seen = await visibleWindow(kmQuery, 's', 1, at(0), at(190), false);
		expect(seen.to!.getTime()).toBeGreaterThan(at(100).getTime());
	});

	it('makes no link for a drive of which one position would show', async () => {
		await drive([0, 0, 500, 0, 0]);
		await pruned(100, home, { knots: 0 });
		const seen = await visibleWindow(kmQuery, 's', 1, at(0), at(40), false);
		expect(seen.from).not.toBeNull();
		expect(seen.from).toEqual(seen.to);
		const request = {
			serverId: 's',
			deviceId: 1,
			window: { kind: 'drive' as const, from: at(0).getTime(), to: at(40).getTime(), keep: null },
			shows: { name: false, speed: true, places: false, ends: false, to: null },
			password: null
		};
		expect(await makeShare(user, request)).toBe(NOTHING_VISIBLE);
	});

	it('takes a spike for a spot, and the first fix without it as well', async () => {
		await pruned(-600, home, { knots: 0 });
		await raw(0, spot(3000), 20, true);
		await raw(10, spot(1200));
		const seen = await visibleWindow(kmQuery, 's', 1, at(0), at(100), true);
		for (const p of [spot(3000), spot(1200), home]) expect(inCircles(p, seen.around)).toBe(true);
	});

	it('seeks the sharp fix among the nearest rows only, not through the history', async () => {
		await pruned(-5000, spot(3000));
		await raw(-4999, spot(3000));
		for (const [table, columns, values] of [
			['km_pruned', 'geom, d_log2', 'ST_SetSRID(ST_MakePoint(20, 10), 4326), 0'],
			['km_positions', 'lat, lon', '10, 20']
		])
			await kmQuery(
				`INSERT INTO ${table} (server_id, id, deviceid, fixtime, accuracy, ${columns})
				 SELECT 's', 1000000 + i, 1, $1::timestamp + i * interval '1 second', 900, ${values}
				   FROM generate_series(1, 1200) AS i`,
				[at(-3000).toISOString()]
			);
		await pruned(10, spot(1000));
		const seen = await visibleWindow(kmQuery, 's', 1, at(0), at(100), true);
		// The rough fix before the window stands alone: the sharp one is out of reach.
		expect(seen.spots.some((p) => metresBetween(p, spot(3000)) < 1)).toBe(false);
		expect(seen.spots.some((p) => metresBetween(p, home) < 1)).toBe(true);
	});

	it('takes the fix after a finished window for its end too', async () => {
		await drive(steps(20));
		// The last fix in the window is bad; the device is seen at its end afterwards.
		await pruned(200, spot(5000));
		await raw(400, spot(2500));
		const seen = await visibleWindow(kmQuery, 's', 1, at(0), at(200), false);
		expect(inCircles(spot(2500), seen.around)).toBe(true);
		expect(seen.spots.length).toBeGreaterThan(0);
	});

	it('breaks every departure off at the circle of the square, not round the spot', async () => {
		const area = areaOf(home);
		const broke: number[] = [];
		const fromHome: number[] = [];
		for (const [north, east] of [
			[1, 0],
			[0, 1],
			[-1, 0],
			[0, -1]
		]) {
			await kmQuery('TRUNCATE km_pruned');
			await pruned(-600, home);
			for (const [i, n] of steps(100, 0, 5).entries())
				await pruned(i * 10, spot(north * n, east * n));
			const [first] = await sent(true);
			broke.push(metresBetween(area, first));
			fromHome.push(metresBetween(home, first));
		}
		for (const d of broke) expect(Math.abs(d - area.m)).toBeLessThanOrEqual(5);
		// The spot is not the middle of what the breaks show.
		expect(Math.max(...fromHome) - Math.min(...fromHome)).toBeGreaterThan(20);
	});

	it('makes no link for a drive that stays inside its areas', async () => {
		const request = (ends: boolean) => ({
			serverId: 's',
			deviceId: 1,
			window: {
				kind: 'drive' as const,
				from: at(0).getTime(),
				to: at(200).getTime(),
				keep: 'week' as const
			},
			shows: { name: false, speed: true, places: false, ends, to: null },
			password: null
		});
		await drive(steps(6, 0, 40));
		expect(await makeShare(user, request(false))).toBe(NOTHING_VISIBLE);
		expect(await makeShare(user, request(true))).toHaveProperty('token');
		for (const [i, n] of steps(20, 300).entries()) await pruned(60 + i * 5, spot(n));
		for (const [i, n] of steps(10, 2000).reverse().entries())
			await pruned(160 + i * 4, spot(n, 900));
		expect(await makeShare(user, request(false))).toHaveProperty('token');
	});

	it('leaves the areas out of distance and top speed', async () => {
		for (const [i, n] of [500, 600, 0, 700, 800].entries())
			await pruned(i * 10, spot(n), { knots: n ? 20 : 80 });
		const all = await queryTripStats('s', 1, at(0), at(100));
		const around: Circle[] = [areaOf(home)];
		const cut = await queryTripStats('s', 1, at(0), at(100), around);
		expect(all!.distanceKm).toBeCloseTo(1.5, 2);
		// Only 500 to 600 and 700 to 800: the step to home and the one from it add nothing.
		expect(cut!.distanceKm).toBeCloseTo(0.2, 2);
		expect(cut!.maxKmh).toBeCloseTo(20 * 1.852, 5);
		expect(cut!.movingS).toBe(20);
		expect(await queryTripStats('s', 1, at(0), at(100), [{ ...home, m: 2000 }])).toBeNull();
	});

	const names = async (live: boolean, around: Circle[] = []) =>
		(await sharedPlaces(user, 's', 1, at(0), new Date(), live, around)).map((p) => p.name).sort();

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
		await pruned(3000, spot(2000), { knots: 0 });
		expect(await names(true)).toEqual(['There']);
		// Still reporting a driving speed: it has not stopped.
		await raw(3010, spot(2000), 20);
		expect(await names(true)).toEqual([]);
		await raw(3020, spot(2000), 0);
		expect(await names(true)).toEqual(['There']);
		// Stopped only just.
		await kmQuery('DELETE FROM km_pruned WHERE fixtime > $1', [at(10).toISOString()]);
		await pruned(3590, spot(2000), { knots: 0 });
		expect(await names(true)).toEqual([]);
	});

	it('takes the points where hidden ends are cut for no stop', async () => {
		await place('Cut in', spot(300));
		await place('Cut out', spot(1700));
		for (const [i, n] of steps(21).entries()) await pruned(i * 10, spot(n));
		const around = [areaOf(home), areaOf(spot(2000))];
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

	it('names nothing for a stop in an area', async () => {
		await place('Start', home);
		await pruned(0, home, { knots: 0 });
		await pruned(600, home, { knots: 0 });
		await pruned(700, spot(2000));
		expect(await names(false, [areaOf(home)])).toEqual([]);
		expect(await names(false)).toEqual(['Start']);
	});
});
