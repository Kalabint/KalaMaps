/**
 * The demo's ring against a real database: KM_TEST_THROWAWAY_DB=1 with POSTGRES_HOST, _PORT,
 * _USER, _PASSWORD of a throwaway server and a KM_DB starting with kmi_ (created when
 * missing, left to the caller to drop). Times and places are invented.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { createPhone, ingest, naiveUtc, type Fix } from '$lib/server/osmand';
import { PEOPLE_RING, TAXI_RING } from '$lib/server/demoRing';

const run =
	process.env.KM_TEST_THROWAWAY_DB === '1' && /^kmi_/.test(process.env.KM_DB ?? '')
		? describe
		: describe.skip;

/** Fixes of one ring, far enough apart that a test sends three rings. */
const N = 60;
const R = TAXI_RING.ms;
const STEP = R / N;
/** The start of the first ring. */
const T0 = Date.UTC(2026, 2, 2);
const at = (i: number) => T0 + i * STEP;

/** The i-th fix: its place is the same every ring. */
const fix = (ms: number, i: number): Fix => ({
	ms,
	lat: 47 + (i % N) * 1e-4,
	lon: 8 + (i % N) * 1e-4,
	speed: 10,
	course: 90,
	altitude: 400,
	accuracy: 3,
	attributes: {}
});

run('a simulated device drives in a ring', () => {
	let taxi = 0;
	let real = 0;
	const UID = 'demo:taxi1';

	/** Sends the fixes (from, to] as their time comes, in batches. */
	async function send(uid: string, from: number, to: number, batch = 20) {
		for (let i = from + 1; i <= to; i += batch) {
			const fixes = [];
			for (let j = i; j < i + batch && j <= to; j++) fixes.push(fix(at(j), j));
			expect(await ingest(uid, fixes, fixes[fixes.length - 1].ms)).toBe('ok');
		}
	}

	/** Beads for every third fix, each counting the two before it, as a pruner leaves them. */
	async function bead(device: number) {
		await kmQuery(
			`INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, d_log2,
			                        skipped_points, skipped_idsum)
			 SELECT server_id, id, deviceid, fixtime, ST_SetSRID(ST_MakePoint(lon, lat), 4326), speed,
			        7, CASE WHEN n > 1 THEN 2 ELSE 0 END, coalesce(before, 0)
			   FROM (SELECT *, row_number() OVER w AS n,
			                lag(id, 1) OVER w + lag(id, 2) OVER w AS before
			           FROM km_positions WHERE deviceid = $1
			         WINDOW w AS (ORDER BY fixtime)) p
			  WHERE n % 3 = 1`,
			[device]
		);
	}

	const rows = async (table: 'km_positions' | 'km_pruned', device: number) =>
		(
			await kmQuery<{ id: string; at: string; lat: number }>(
				`SELECT id, fixtime::text AS at,
				        ${table === 'km_positions' ? 'lat' : 'ST_Y(geom)'} AS lat
				   FROM ${table} WHERE deviceid = $1 ORDER BY fixtime`,
				[device]
			)
		).rows.map((r) => ({ ms: Number(r.id), at: r.at, lat: r.lat }));

	/** The device's rows are one ring up to the fix `last`, each in the place of its time. */
	async function expectRing(last: number) {
		const want = Array.from({ length: N }, (_, k) => last - N + 1 + k);
		const got = await rows('km_positions', taxi);
		expect(got.map((r) => r.ms)).toEqual(want.map(at));
		got.forEach((r, k) => {
			expect(r.lat).toBeCloseTo(fix(0, want[k]).lat!, 9);
			expect(Date.parse(r.at.replace(' ', 'T') + 'Z')).toBe(r.ms);
		});
		const beads = await rows('km_pruned', taxi);
		expect(beads.map((r) => r.ms)).toEqual(want.filter((i) => (i - 1) % 3 === 0).map(at));
		for (const b of beads) expect(b.lat).toBeCloseTo(fix(0, (b.ms - T0) / STEP).lat!, 9);
	}

	beforeAll(async () => {
		await kmQuery('SELECT 1');
		for (const file of ['../loader/schema.sql', '../pruner/schema.sql'])
			await kmQuery(readFileSync(file, 'utf8'));
	}, 60_000);

	const clear = () =>
		kmQuery('TRUNCATE km_positions, km_pruned, km_devices, km_deleted_devices CASCADE');
	afterAll(async () => void (await clear()));

	beforeEach(async () => {
		await clear();
		taxi = (await createPhone('Taxi', UID))!.deviceId;
		real = (await createPhone('Real', 'demo-phone'))!.deviceId;
		await send(UID, 0, N);
		await send('demo-phone', 0, N);
		await bead(taxi);
		await bead(real);
		await kmQuery(`UPDATE km_positions SET is_spike = false, ingested_at = '2026-01-01'`);
	});

	it('moves the rows on and adds none', async () => {
		const others = [await rows('km_positions', real), await rows('km_pruned', real)];
		await send(UID, N, 3 * N);
		await expectRing(3 * N);
		// a fix sent twice changes nothing
		await send(UID, 3 * N - 20, 3 * N);
		await expectRing(3 * N);

		// what a bead counts moved with it, and a moved row is judged and freshly in
		const sums = await kmQuery<{ wrong: number }>(
			`SELECT count(*)::int AS wrong FROM km_pruned b
			  WHERE deviceid = $1 AND skipped_points = 2 AND fixtime > $2 AND skipped_idsum <>
			        (SELECT sum(id) FROM (SELECT id FROM km_positions p WHERE p.deviceid = b.deviceid
			           AND p.fixtime < b.fixtime ORDER BY fixtime DESC LIMIT 2) two)`,
			// the oldest bead counts fixes that have gone round
			[taxi, naiveUtc(at(2 * N + 3))]
		);
		expect(sums.rows[0].wrong).toBe(0);
		const kept = await kmQuery<{ n: number }>(
			`SELECT count(*)::int AS n FROM km_positions
			  WHERE deviceid = $1 AND is_spike = false AND ingested_at > '2026-02-01'`,
			[taxi]
		);
		expect(kept.rows[0].n).toBe(N);

		// the real device beside it, one ring older than the fixes it sends, only gets more
		await send('demo-phone', N, N + 20);
		const after = await rows('km_positions', real);
		expect(after.slice(0, N)).toEqual(others[0]);
		expect(after).toHaveLength(N + 20);
		expect(await rows('km_pruned', real)).toEqual(others[1]);
	});

	// demoTaxi.ts sends a day back at most: here a third of a ring
	it.each([0.2, 0.5, 1.5, 3])('catches up after standing still for %s rings', async (rings) => {
		const now = N + rings * N;
		await send(UID, now - Math.min(rings * N, N / 3), now);
		await expectRing(now);
		await send(UID, now, now + N);
		await expectRing(now + N);
	});

	it('takes a fix far ahead of the clock as any other', async () => {
		expect(await ingest(UID, [fix(at(10 * N), 0)], at(N))).toBe('ok');
		expect(await rows('km_positions', taxi)).toHaveLength(N + 1);
		expect((await rows('km_pruned', taxi))[0].ms).toBe(at(1));
	});

	it('keeps the wall clock of the people over a change of summer time', async () => {
		const uid = 'demo-early-20260105';
		const id = (await createPhone('Early', uid))!.deviceId;
		// 12:00 in Zurich, in winter and in summer, one ring apart
		const winter = Date.UTC(2026, 0, 15, 11);
		const summer = Date.UTC(2026, 6, 16, 10);
		expect(summer - winter).toBe(PEOPLE_RING.ms - 3_600_000);
		expect(await ingest(uid, [fix(winter, 1)], winter)).toBe('ok');
		expect(await ingest(uid, [fix(summer, 1)], summer)).toBe('ok');
		expect((await rows('km_positions', id)).map((r) => r.ms)).toEqual([summer]);
	});
});
