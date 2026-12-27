/**
 * The sender and the housekeeping against a real database (KM_TEST_THROWAWAY_DB=1 with
 * POSTGRES_HOST, _PORT, _USER, _PASSWORD and a KM_DB of its own, km_positions from
 * loader/schema.sql in it, which is emptied of messages here and left to the caller to drop).
 */
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Db from '$lib/server/storage/kalamapsDb';
import { deliverOne, dropOldEvents, rhythm } from '$lib/server/messages/notifier';
import { kmQuery } from '$lib/server/storage/kalamapsDb';

const long = vi.hoisted(() => ({ calls: 0, fail: false }));
vi.mock('$lib/server/storage/kalamapsDb', async (original) => {
	const real = await original<typeof Db>();
	return {
		...real,
		kmQueryLong: (text: string, params?: unknown[]) => {
			long.calls++;
			if (long.fail) throw new Error('canceling statement due to statement timeout');
			return real.kmQueryLong(text, params);
		}
	};
});

const run =
	process.env.KM_TEST_THROWAWAY_DB === '1' && /^kmi_/.test(process.env.KM_DB ?? '')
		? describe
		: describe.skip;

const one = async <T>(sql: string, p: unknown[] = []) => (await kmQuery(sql, p)).rows[0] as T;

run('message events in the database', () => {
	const servers: Server[] = [];
	let user = 0;

	async function listen(handler: Parameters<typeof createServer>[1]) {
		const s = createServer(handler);
		servers.push(s);
		await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
		return `http://127.0.0.1:${(s.address() as { port: number }).port}/`;
	}

	async function rule(url: string, device: number, kind = 'arrives') {
		const t = await one<{ id: string }>(
			`INSERT INTO km_msg_targets (name, kind, url) VALUES ($1, 'webhook', $2) RETURNING id`,
			[`t${device}`, url]
		);
		await kmQuery(
			`INSERT INTO km_devices (server_id, device_id, name, source) VALUES ('osmand', $1, 'd', 'osmand')`,
			[device]
		);
		const r = await one<{ id: string }>(
			`INSERT INTO km_msg_rules (user_id, server_id, device_id, kind, target_id)
			 VALUES ($1, 'osmand', $2, $3, $4) RETURNING id`,
			[user, device, kind, t.id]
		);
		return Number(r.id);
	}

	/** `n` events of one rule, the first `ageS` old, each a second older than the one before. */
	const events = (ruleId: number, n: number, ageS = 0, status = 'pending') =>
		kmQuery(
			`INSERT INTO km_msg_events (rule_id, event_at, status, sent_at)
			 SELECT $1, now() - make_interval(secs => $3 + i), $4,
			        CASE WHEN $4 = 'sent' THEN now() - make_interval(secs => $3 + i) END
			   FROM generate_series(1, $2::int) i`,
			[ruleId, n, ageS, status]
		);

	const count = async (ruleId: number, where: string) =>
		(
			await one<{ n: number }>(
				`SELECT count(*)::int AS n FROM km_msg_events WHERE rule_id = $1 AND ${where}`,
				[ruleId]
			)
		).n;

	beforeAll(async () => {
		await kmQuery('SELECT 1');
	}, 60_000);

	beforeEach(async () => {
		await kmQuery(
			`TRUNCATE km_msg_events, km_msg_rules, km_msg_devices, km_msg_targets, km_devices, km_users CASCADE`
		);
		await kmQuery('DELETE FROM km_positions');
		user = Number(
			(
				await one<{ id: string }>(
					`INSERT INTO km_users (username, is_admin) VALUES ('a', true) RETURNING id`
				)
			).id
		);
	});

	afterAll(() => {
		for (const s of servers) {
			s.closeAllConnections();
			s.close();
		}
	});

	it('pays one timeout for a target that does not answer', { timeout: 60_000 }, async () => {
		let got = 0;
		const dead = await rule(await listen(() => {}), 1);
		const living = await rule(
			await listen((_, res) => {
				got++;
				res.end('ok');
			}),
			2
		);
		await events(dead, 10);
		await events(living, 10);
		const start = Date.now();
		while (await deliverOne());
		expect(got).toBe(10);
		expect(Date.now() - start).toBeLessThan(15_000);
		expect(await count(dead, `status = 'pending' AND last_error = 'no answer'`)).toBe(10);
		expect(await count(dead, 'attempts = 1')).toBe(1);
		expect(await count(dead, 'attempts = 0')).toBe(9);
		expect(await count(dead, `next_try_at > now() + interval '30 seconds'`)).toBe(10);
	});

	it('gives up on an event past the age beyond which nothing is sent', async () => {
		let got = 0;
		const url = await listen((_, res) => {
			got++;
			res.end('ok');
		});
		const r = await rule(url, 1);
		await events(r, 1, 7 * 3600);
		await events(r, 1, 8 * 3600);
		await kmQuery(
			`UPDATE km_msg_events SET last_error = 'no answer' WHERE event_at < now() - interval '450 minutes'`
		);
		// A silence is as old as the last report: its age is counted from when it was noticed.
		const silent = await rule(url, 2, 'silent');
		await kmQuery('UPDATE km_msg_rules SET hours = 6 WHERE id = $1', [silent]);
		await events(silent, 1, 8 * 3600);
		while (await deliverOne());
		expect(await count(r, `status = 'late'`)).toBe(1);
		expect(await count(r, `status = 'failed'`)).toBe(1);
		expect(await count(silent, `status = 'sent'`)).toBe(1);
		expect(got).toBe(1);
	});

	it('tries the rhythm read once a day also when it fails, and keeps what it knew', async () => {
		const d = { serverId: 'osmand', deviceId: 1 };
		await rule('http://127.0.0.1:1/', 1, 'silent');
		long.calls = 0;
		expect(await rhythm(d)).toBeNull();
		expect(long.calls).toBe(1);
		await kmQuery(`UPDATE km_msg_devices SET usual_s = 900, usual_at = now() - interval '2 days'`);
		long.fail = true;
		expect(await rhythm(d)).toBe(900);
		expect(await rhythm(d)).toBe(900);
		expect(long.calls).toBe(2);
		long.fail = false;
	});

	it('drops events after 30 days, but not what the list reads', async () => {
		const day = 86_400;
		const a = await rule('http://127.0.0.1:1/', 1);
		await events(a, 3, 40 * day, 'sent');
		await events(a, 2, 35 * day, 'failed');
		await events(a, 1, 10 * day, 'late');
		const b = await rule('http://127.0.0.1:1/', 2);
		await events(b, 2, 45 * day, 'sent');
		await events(b, 2, 50 * day, 'pending');
		const c = await rule('http://127.0.0.1:1/', 3);
		await events(c, 2, 40 * day, 'late');
		await dropOldEvents();
		// the newest sent one, and the one inside the 30 days
		expect(await count(a, `status = 'sent'`)).toBe(1);
		expect(await count(a, `status = 'failed'`)).toBe(0);
		expect(await count(a, `status = 'late'`)).toBe(1);
		// pending ones, the last of which is also the rule's newest, and the last sent time
		expect(await count(b, `status = 'pending'`)).toBe(2);
		expect(await count(b, `status = 'sent'`)).toBe(1);
		expect(await count(c, 'true')).toBe(1);
	});
});
