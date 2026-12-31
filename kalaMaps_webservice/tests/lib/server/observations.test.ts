/** The raw data access without a database: its times and cursors, its counts and its one answer. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn(), kmQueryLong: vi.fn() }));
vi.mock('$lib/server/devicePoints', () => ({ devicePoints: vi.fn() }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import {
	cursorText,
	holdStream,
	naiveUtcOf,
	observationChunks,
	parseCursor,
	pulledStream
} from '$lib/server/observations';
import {
	keyAuth,
	KEY_PER_MIN,
	OBSERVATIONS_PER_MIN
} from '$lib/server/security/apiKeyAuth';
import { OBSERVATIONS_ROUTE } from '$lib/server/api/catalog';
import { _resetForTests } from '$lib/server/security/rateLimiter';
import { GET } from '../../../src/routes/(protected)/api/observations/+server';

const KEY = 'kmk_' + 'k'.repeat(43);

beforeEach(() => {
	_resetForTests();
	vi.mocked(kmQuery).mockReset();
});

describe('times and cursors', () => {
	it('keeps microseconds and turns the offset into UTC', () => {
		expect(naiveUtcOf('2026-03-01T01:00:00.123456+01:00')).toBe('2026-03-01 00:00:00.123456');
		expect(naiveUtcOf('2026-03-01T00:00Z')).toBe('2026-03-01 00:00:00.000000');
		expect(naiveUtcOf('2026-02-28T23:30:00.5-0030')).toBe('2026-03-01 00:00:00.500000');
	});

	it('refuses what names no instant', () => {
		for (const bad of [
			'2026-03-01T00:00:00',
			'2026-02-30T00:00:00Z',
			'2026-03-01T24:00:00Z',
			'2026-03-01T00:00:00 01:00',
			'2026-03-01T00:00:00.1234567Z',
			'-infinity'
		]) {
			expect(naiveUtcOf(bad), bad).toBeNull();
		}
	});

	it('reads its own cursor back and nothing else', () => {
		const c = { at: '2026-03-01 00:00:00.000007', id: '900719925474099300', src: 1 as const };
		expect(parseCursor(cursorText(c))).toEqual(c);
		expect(parseCursor('2026-03-01T00:00:00Z~1~0')).toBeNull();
		expect(parseCursor('2026-03-01T00:00:00.000007Z~1~2')).toBeNull();
	});
});

describe('the statement of a window', () => {
	const statement = async (table: 'raw' | 'pruned' | null) => {
		// No end of a window found, then no row in it.
		vi.mocked(kmQuery).mockResolvedValue({ rows: [] } as never);
		const chunks = observationChunks({
			serverId: 'a',
			deviceId: 1,
			from: '2026-03-01 00:00:00.000000',
			to: '2026-03-02 00:00:00.000000',
			after: { at: '2026-03-01 12:00:00.000000', id: '5', src: 0 },
			limit: null,
			table,
			reconstructed: false,
			every: 1
		});
		for await (const chunk of chunks) expect(chunk).toContain('"record":"end"');
		return vi.mocked(kmQuery).mock.calls.at(-1)![0];
	};

	it.each([
		['raw', 'raw' as const, ['km_pruned p']],
		['pruned', 'pruned' as const, ['km_positions r']],
		['both', null, ['km_pruned p', 'km_positions r']]
	])('bounds the joined table by the window, for table %s', async (_, table, joined) => {
		const sql = await statement(table);
		const joins = [...sql.matchAll(/LEFT JOIN \(SELECT \* FROM (\w+) WHERE (.*?)\) (\w) ON/g)];
		expect(joins.map((j) => `${j[1]} ${j[3]}`)).toEqual(joined);
		// The window alone: a cursor there would lose the other copy of the row it names.
		for (const [, , where] of joins) {
			expect(where).toBe(
				'server_id = $1 AND deviceid = $2 AND fixtime >= $3::timestamp AND fixtime <= $4'
			);
		}
		expect(sql).not.toMatch(/JOIN km_/);
	});
});

describe('the count of 20', () => {
	const call = async (route: string) => {
		vi.mocked(kmQuery).mockResolvedValue({
			rows: [{ id: '7', username: 'u', key_id: '4', last_used_at: new Date() }]
		} as never);
		const url = new URL('http://192.0.2.10:27155/api/x');
		const event = {
			url,
			request: new Request(url, { headers: { authorization: `Bearer ${KEY}` } }),
			locals: {},
			route: { id: route },
			params: {},
			isSubRequest: false,
			getClientAddress: () => '192.0.2.50'
		};
		return keyAuth(event as never, () => new Response('reached'), KEY);
	};

	it('counts observations apart from the other requests of a key', async () => {
		for (let i = 0; i < OBSERVATIONS_PER_MIN; i++) {
			expect((await call(OBSERVATIONS_ROUTE)).status).toBe(200);
		}
		const over = await call(OBSERVATIONS_ROUTE);
		expect(over.status).toBe(429);
		expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
		for (let i = 0; i < KEY_PER_MIN; i++) {
			expect((await call('/(protected)/api/devices')).status).toBe(200);
		}
		expect((await call('/(protected)/api/devices')).status).toBe(429);
	});
});

describe('one open answer a key', () => {
	/** A request of key 4, as a session user who may read every device. */
	const event = (query = '') => {
		const url = new URL(`http://192.0.2.10:27155/api/observations?device=a:1${query}`);
		return {
			url,
			locals: { user: { id: 7, isAdmin: true }, apiKey: { id: 4 } }
		} as unknown as RequestEvent;
	};

	beforeEach(() => {
		vi.mocked(kmQuery).mockImplementation((async (sql: string) => {
			if (sql.includes('FROM km_devices')) return { rows: [], rowCount: 1 };
			return { rows: [] };
		}) as never);
	});

	it('refuses a second until the first is read or dropped', async () => {
		const first = await GET(event());
		const second = await GET(event());
		expect(second.status).toBe(429);
		expect(second.headers.get('retry-after')).toBeTruthy();

		expect(await first.text()).toBe('{"record":"end","more":false,"observations":0}\n');
		const third = await GET(event());
		await third.body!.cancel();
		const fourth = await GET(event());
		expect(fourth.status).toBe(200);
		await fourth.text();
	});

	it('takes no hold for a request it refuses', async () => {
		await expect(GET(event('&limit=0'))).rejects.toMatchObject({ status: 400 });
		await expect(GET(event('&table=both'))).rejects.toMatchObject({ status: 400 });
		await expect(GET(event('&after=x'))).rejects.toMatchObject({ status: 400 });
		const release = holdStream(4);
		expect(release).not.toBeNull();
		release!();
	});

	it('reads nothing ahead, and ends when the client goes', async () => {
		let made = 0;
		const done = vi.fn();
		const gone = new AbortController();
		async function* chunks() {
			for (;;) yield `${++made}\n`;
		}
		const reader = pulledStream(chunks(), gone.signal, done).getReader();
		await new Promise((r) => setTimeout(r, 5));
		expect(made).toBe(0);
		await reader.read();
		await new Promise((r) => setTimeout(r, 5));
		expect(made).toBe(1);
		gone.abort();
		expect(done).toHaveBeenCalledTimes(1);
		expect((await reader.read()).done).toBe(true);
		expect(done).toHaveBeenCalledTimes(1);
		expect(made).toBe(1);
	});
});
