/**
 * The stream and the pages against the tables, on a real database (KM_TEST_THROWAWAY_DB=1
 * with POSTGRES_HOST, _PORT, _USER, _PASSWORD and a KM_DB of its own, holding
 * loader/schema.sql and pruner/schema.sql, left to the caller to drop). Every row is
 * invented.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { setUserDevices } from '$lib/server/devices';
import { GET } from '../../../src/routes/(protected)/api/observations/+server';

const run =
	process.env.KM_TEST_THROWAWAY_DB === '1' && /^kmi_obs/.test(process.env.KM_DB ?? '')
		? describe
		: describe.skip;

type Line = Record<string, unknown> & { record: string; id?: string; stored_in?: string[] };

const BIG = '{"big":12345678901234567890,\n "text":"a\\nb","ratio":0.1000000000000000000001}';
const BOTH = ['km_positions', 'km_pruned'];

run('stored observations against the tables', () => {
	let user = 0;

	const answer = async (query: string) => {
		const url = new URL(`http://192.0.2.10:27155/api/observations?${query}`);
		const res = await GET({
			url,
			locals: { user: { id: user, isAdmin: false } }
		} as unknown as RequestEvent);
		const text = await res.text();
		return { text, lines: text.split('\n').filter(Boolean) };
	};
	const records = (lines: string[]) => lines.map((l) => JSON.parse(l) as Line);

	/** Page after page: the position lines and notes as written, and each end record. */
	const paged = async (query: string, limit: number) => {
		const lines: string[] = [];
		const ends: Line[] = [];
		let after = '';
		for (;;) {
			const page = (await answer(`${query}&limit=${limit}${after}`)).lines;
			const end = JSON.parse(page.pop()!) as Line;
			expect(end.record).toBe('end');
			expect(records(page).filter((l) => l.record === 'position').length).toBeLessThanOrEqual(limit);
			lines.push(...page);
			ends.push(end);
			if (!end.more) return { lines, ends };
			after = `&after=${encodeURIComponent(String(end.after))}`;
		}
	};

	const streamed = async (query: string) => {
		const { lines } = await answer(query);
		const end = JSON.parse(lines.pop()!) as Line;
		expect(end).toMatchObject({ record: 'end', more: false });
		return { lines, end };
	};

	/** The rows as the tables hold them, in the answer's order, one per copy that differs. */
	const stored = async (device: number) =>
		(
			await kmQuery<Record<string, unknown>>(
				`WITH r AS (SELECT id, fixtime, lon, lat, altitude, accuracy, course, speed, attributes,
				              is_spike FROM km_positions WHERE server_id = 'north' AND deviceid = $1),
				 p AS (SELECT id, fixtime, ST_X(geom) AS lon, ST_Y(geom) AS lat, altitude, accuracy, course,
				              speed, attributes FROM km_pruned WHERE server_id = 'north' AND deviceid = $1),
				 same AS (SELECT r.id FROM r JOIN p USING (id)
				   WHERE (r.fixtime, r.lon, r.lat, r.altitude, r.accuracy, r.course, r.speed, r.attributes)
				     IS NOT DISTINCT FROM
				     (p.fixtime, p.lon, p.lat, p.altitude, p.accuracy, p.course, p.speed, p.attributes))
				 SELECT id::text, to_char(fixtime, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS fixtime, lon, lat,
				        altitude, accuracy, course, speed AS speed_kn, attributes, src, gps_error, stored_in
				 FROM (
				   SELECT r.*, 0 AS src, is_spike AS gps_error,
				     CASE WHEN id IN (SELECT id FROM same) THEN 'both' ELSE 'raw' END AS stored_in FROM r
				   UNION ALL
				   SELECT p.*, NULL, 1, NULL, 'pruned' FROM p WHERE id NOT IN (SELECT id FROM same)
				 ) w ORDER BY w.fixtime, w.id, w.src`,
				[device]
			)
		).rows;

	const expectRows = async (lines: string[], device: number) => {
		const rows = await stored(device);
		const got = lines.filter((l) => l.startsWith('{"record":"position"'));
		expect(got.length).toBe(rows.length);
		rows.forEach((row, i) => {
			const at = got[i];
			const attrs = row.attributes as string | null;
			let json = true;
			try {
				JSON.parse(attrs ?? 'null');
			} catch {
				json = false;
			}
			const line = JSON.parse(at) as Line;
			expect([line.id, line.fixtime]).toEqual([row.id, row.fixtime]);
			for (const k of ['lon', 'lat', 'altitude', 'accuracy', 'course', 'speed_kn']) {
				expect(line[k], `${row.id} ${k}`).toBe(row[k]);
			}
			// The stored text itself, long integers and all.
			if (attrs === null) expect(line.attributes).toBeNull();
			else if (json) expect(at).toContain(`"attributes":${attrs.replace(/[\r\n]/g, ' ')}`);
			else expect(line).toMatchObject({ attributes_text: attrs });
			expect(line.stored_in).toEqual(
				row.stored_in === 'both' ? BOTH : [row.stored_in === 'raw' ? BOTH[0] : BOTH[1]]
			);
			if (row.src === 0) expect(line.gps_error).toBe(row.gps_error);
			else expect(line).not.toHaveProperty('gps_error');
		});
	};

	beforeAll(async () => {
		await kmQuery('SELECT 1');
		await kmQuery(
			'TRUNCATE km_positions, km_pruned, km_share_tokens, km_devices, km_users CASCADE'
		);
		await kmQuery(
			`INSERT INTO km_devices (server_id, device_id, name) VALUES
			 ('north', 1, 'Rover'), ('north', 2, 'Cart'), ('south', 1, 'Other')`
		);
		user = Number(
			(await kmQuery<{ id: string }>(`INSERT INTO km_users (username) VALUES ('a') RETURNING id`))
				.rows[0].id
		);
		await setUserDevices(user, [
			{ serverId: 'north', deviceId: 1 },
			{ serverId: 'north', deviceId: 2 }
		]);

		// id, seconds past the start, lon, lat, speed, attributes, is_spike
		const raw: [number, string, number, number, number | null, string | null, boolean | null][] = [
			[11, '00', 20.123456789012344, 10.000000000000002, 0, '{"ignition":true}', false],
			[12, '01.123456', 20.1, 10.1, null, null, false],
			[13, '02', 20.2, 10.2, 250, '{"flag":1}', true],
			[15, '03', 20.3, 10.3, 5, '{}', null],
			[14, '03', 20.4, 10.4, 6, '{}', false],
			[16, '04', 0, 0, 0, BIG, false],
			[17, '05', 20.5, 10.5, 7.000000000000001, 'no json {', false],
			[18, '06', 20.6, 10.6, 8, '{"power":12.6}', false],
			[20, '08', 20.8, 10.8, 9, '{"v":1}', false]
		];
		for (const [id, s, lon, lat, speed, attrs, spike] of raw) {
			await kmQuery(
				`INSERT INTO km_positions (server_id, id, deviceid, fixtime, lon, lat, speed, attributes, is_spike)
				 VALUES ('north', $1, 1, timestamp '2026-03-01 10:00:00' + $2 * interval '1 second', $3, $4, $5, $6, $7)`,
				[id, s, lon, lat, speed, attrs, spike]
			);
		}
		// Kept rows: the same values, then one that differs, then one with no raw row.
		await kmQuery(
			`INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, attributes, d_log2, skipped_points)
			 SELECT server_id, id, deviceid, fixtime, ST_SetSRID(ST_MakePoint(lon, lat), 4326), speed, attributes, 7, 3
			 FROM km_positions WHERE deviceid = 1 AND id IN (11, 14, 16, 17, 18, 20)`
		);
		await kmQuery(`UPDATE km_pruned SET speed = 99 WHERE id = 20 AND deviceid = 1`);
		await kmQuery(
			`UPDATE km_pruned SET att_compressed = '{"power<":[11.90,2,1],"speed>":[50,1,null],"event=":[[239,3,1],[240,1,0]]}'
			 WHERE id = 18 AND deviceid = 1`
		);
		await kmQuery(
			`INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, d_log2)
			 VALUES ('north', 19, 1, '2026-03-01 10:00:07.000001', ST_SetSRID(ST_MakePoint(20.7, 10.7), 4326), 4)`
		);
		// More than a window holds, some at one instant.
		await kmQuery(
			`INSERT INTO km_positions (server_id, id, deviceid, fixtime, lon, lat, is_spike)
			 SELECT 'north', i, 2, timestamp '2026-03-01' + (i / 3) * interval '1 second', 20, 10, false
			 FROM generate_series(1, 4500) i`
		);
		await kmQuery(
			`INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, d_log2)
			 SELECT server_id, id, deviceid, fixtime, ST_SetSRID(ST_MakePoint(lon, lat), 4326), 4
			 FROM km_positions WHERE deviceid = 2 AND id % 5 = 0`
		);
		await kmQuery('ANALYZE km_positions, km_pruned');
	}, 60_000);

	it('streams every row once, as stored', async () => {
		const { lines, end } = await streamed('device=north:1');
		await expectRows(lines, 1);
		// eleven lines: ten ids, one of them with two copies that differ
		expect(end.observations).toBe(11);
		expect(lines.join('\n')).toContain('"fixtime":"2026-03-01T10:00:01.123456Z"');
	});

	it.each([1, 2, 7])('joins pages of %i to the same answer', async (limit) => {
		const query = 'device=north:1&reconstructed=1';
		const { lines } = await paged(query, limit);
		expect(lines).toEqual((await streamed(query)).lines);
		await expectRows(lines, 1);
	});

	it('walks windows without losing or repeating a row', async () => {
		const { lines } = await streamed('device=north:2');
		expect(lines).toHaveLength(4500);
		await expectRows(lines, 2);
		expect((await paged('device=north:2', 997)).lines).toEqual(lines);
	}, 60_000);

	it('gives the value notes only when asked, as records of their own', async () => {
		expect((await streamed('device=north:1')).lines.join('')).not.toContain('reconstructed');
		const got = records((await streamed('device=north:1&reconstructed=1')).lines);
		const notes = got.filter((l) => l.record === 'reconstructed');
		expect(notes.map((n) => [n.key, n.extreme, n.value, n.fixtime])).toEqual([
			['event', 'code', 239, '2026-03-01T10:00:03.000000Z'],
			['power', 'min', 11.9, '2026-03-01T10:00:04.000000Z'],
			['event', 'code', 240, '2026-03-01T10:00:05.000000Z'],
			['speed', 'max', 50, '2026-03-01T10:00:05.000000Z']
		]);
		expect(notes[0]).toMatchObject({ host_id: '18', ignition: 1 });
		expect(notes[3]).toMatchObject({ unit: 'km/h', ignition: null });
		expect(notes.every((n) => !('lat' in n))).toBe(true);
	});

	it('restricts to one table', async () => {
		const ids = async (table: string) =>
			records((await streamed(`device=north:1&table=${table}`)).lines).map((l) => l.id);
		expect(await ids('raw')).toEqual(['11', '12', '13', '14', '15', '16', '17', '18', '20']);
		expect(await ids('pruned')).toEqual(['11', '14', '16', '17', '18', '19', '20']);
		const pruned = records((await paged('device=north:1&table=pruned', 2)).lines);
		expect(pruned.map((l) => l.id)).toEqual(await ids('pruned'));
		expect(pruned[0]).toMatchObject({ stored_in: BOTH, gps_error: false, d_log2: 7 });
	});

	it('bounds by time, both ends included, to the microsecond', async () => {
		const q = 'device=north:1&from=2026-03-01T10:00:01.123456Z&to=2026-03-01T11:00:03%2B01:00';
		expect(records((await streamed(q)).lines).map((l) => l.id)).toEqual(['12', '13', '14', '15']);
	});

	it('samples only when asked, and pages the sample alike', async () => {
		const { lines, end } = await streamed('device=north:1&every=3');
		const all = (await streamed('device=north:1')).lines;
		expect(lines).toEqual(all.filter((_, i) => i % 3 === 0));
		expect(end.sampled).toEqual({ method: 'every_nth', every: 3, observations_before_sampling: 11 });
		const pages = await paged('device=north:1&every=3', 2);
		expect(pages.lines).toEqual(lines);
		const counted = pages.ends.map(
			(e) => (e.sampled as { observations_before_sampling: number }).observations_before_sampling
		);
		expect(counted.reduce((a, n) => a + n, 0)).toBe(11);
	});

	it('refuses a device the user has no grant for', async () => {
		await expect(answer('device=south:1')).rejects.toMatchObject({ status: 403 });
	});
});
