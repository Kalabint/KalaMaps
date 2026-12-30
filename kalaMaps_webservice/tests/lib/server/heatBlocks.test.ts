import { inflateSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HEAT_DEFAULTS, merc, type HeatGrid } from '$lib/utils/heatGrid';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn(), kmQueryLong: vi.fn() }));
const db = await import('$lib/server/storage/kalamapsDb');
const { heatBlock, rangeParts } = await import('$lib/server/heatBlocks');
const { transientMemo } = await import('$lib/server/cache/transientMemo');

const t = (s: string) => Date.parse(s);

describe('rangeParts', () => {
	const now = t('2026-10-04T15:00:00Z');

	it('splits a range up to now into closed months, this month and today', () => {
		expect(rangeParts(t('2017-01-01T00:00:00Z'), t('2026-10-04T16:00:00Z'), now)).toEqual([
			{ from: t('2017-01-01T00:00:00Z'), to: t('2026-10-01T00:00:00Z') - 1, cached: true },
			{ from: t('2026-10-01T00:00:00Z'), to: t('2026-10-04T00:00:00Z') - 1, cached: true },
			{ from: t('2026-10-04T00:00:00Z'), to: t('2026-10-04T16:00:00Z'), cached: false }
		]);
	});

	it('keeps a past range whole where it ends', () => {
		expect(rangeParts(t('2025-01-01T00:00:00Z'), t('2025-06-30T00:00:00Z'), now)).toEqual([
			{ from: t('2025-01-01T00:00:00Z'), to: t('2025-06-30T00:00:00Z'), cached: true }
		]);
	});

	it('reads yesterday live until the pruner has written it', () => {
		const parts = rangeParts(t('2026-10-02T00:00:00Z'), t('2026-10-04T01:00:00Z'), t('2026-10-04T00:10:00Z'));
		expect(parts.at(-1)).toEqual({ from: t('2026-10-03T00:00:00Z'), to: t('2026-10-04T01:00:00Z'), cached: false });
	});
});

describe('transientMemo', () => {
	it('makes a value once for every request waiting for it', async () => {
		const get = transientMemo<number>({ mb: 1, bytesOf: () => 8 });
		const make = vi.fn(async () => 42);
		expect(await Promise.all([get('a', make), get('a', make)])).toEqual([42, 42]);
		expect(await get('a', make)).toBe(42);
		expect(make).toHaveBeenCalledTimes(1);
	});

	it('cancels the work once every request waiting for it has gone', async () => {
		const get = transientMemo<number>({ mb: 1, bytesOf: () => 8 });
		let seen: AbortSignal | undefined;
		const make = (s: AbortSignal) => {
			seen = s;
			return new Promise<number>(() => {});
		};
		const [a, b] = [new AbortController(), new AbortController()];
		const pa = get('k', make, a.signal);
		const pb = get('k', make, b.signal);
		a.abort();
		await expect(pa).rejects.toThrow('Aborted');
		expect(seen?.aborted).toBe(false);
		b.abort();
		await expect(pb).rejects.toThrow('Aborted');
		expect(seen?.aborted).toBe(true);
	});
});

describe('heatBlock zoomed in', () => {
	// A straight east-west drive at 10 m/s, one fix a second.
	const lat = 47.0;
	const n = 1200;
	const packed = Buffer.alloc(n * 12);
	for (let i = 0; i < n; i++) {
		const lng = 8.0 + i * (10 / (111_320 * Math.cos((lat * Math.PI) / 180)));
		packed.writeInt32BE(1_780_000_000 + i, i * 12);
		packed.writeInt32BE(Math.round(lng * 1e7), i * 12 + 4);
		packed.writeInt32BE(Math.round(lat * 1e7), i * 12 + 8);
	}
	const query = vi.mocked(db.kmQueryLong);
	beforeEach(() => {
		query.mockReset();
		query.mockImplementation(async () => ({ rows: [{ s: 'srv', d: '1', part: 0, packed }] }) as never);
	});

	const zr = 18;
	const [mx, my] = merc(8.042, lat);
	const bx = Math.floor(mx * 2 ** zr);
	const by = Math.floor(my * 2 ** zr);
	const block = (dx: number): HeatGrid => ({ zr, x0: (bx + dx) * 512, y0: by * 512, w: 512, h: 512 });
	const q = (g: HeatGrid, from: string) => ({
		refs: [{ serverId: 'srv', deviceId: 1 }],
		from: new Date(from),
		to: new Date('2026-06-01T00:00:00Z'),
		s: HEAT_DEFAULTS,
		g,
		tier: { log2M: 3, distanceM: 8, timeMin: 64, minZoom: 19 }
	});
	const counts = (b: Buffer) => new Uint16Array(new Uint8Array(inflateSync(b)).buffer);

	it('reads the cells under a view once for all its blocks', async () => {
		const bodies = await Promise.all(
			[-2, -1, 0, 1, 2].map((dx) => heatBlock(q(block(dx), '2025-06-01T00:00:00Z')))
		);
		// Five neighbouring blocks: at most 2 x 2 cells read between them.
		expect(query.mock.calls.length).toBeLessThanOrEqual(4);
		// The drive crosses every block: each has its line.
		for (const b of bodies) expect(counts(b.body).filter((v) => v > 0).length).toBeGreaterThanOrEqual(511);
	});

	it('cuts a block out of its region as its own drawing would have it', async () => {
		// Too big for a region: drawn on its own.
		const m = 1000;
		const big = await heatBlock(
			q({ zr, x0: bx * 512 - m, y0: by * 512 - m, w: 512 + 2 * m, h: 512 + 2 * m }, '2025-05-01T00:00:00Z')
		);
		const cut = await heatBlock(q(block(0), '2025-05-01T00:00:00Z'));
		const a = counts(big.body);
		const inner = Array.from({ length: 512 }, (_, y) =>
			Array.from(a.subarray((y + m) * (512 + 2 * m) + m, (y + m) * (512 + 2 * m) + m + 512))
		).flat();
		expect(inner).toEqual(Array.from(counts(cut.body)));
		expect(inner.some((v) => v > 0)).toBe(true);
	});
});

describe('heatBlock statement', () => {
	const query = vi.mocked(db.kmQueryLong);
	const sent = async (refs: { serverId: string; deviceId: number }[], from: string) => {
		query.mockReset();
		query.mockImplementation(async () => ({ rows: [] }) as never);
		await heatBlock({
			refs,
			from: new Date(from),
			to: new Date('2025-09-01T00:00:00Z'),
			s: HEAT_DEFAULTS,
			g: { zr: 11, x0: 1072 * 512, y0: 715 * 512, w: 512, h: 512 },
			tier: { log2M: 6, distanceM: 64, timeMin: 64, minZoom: 12 }
		});
		const [sql, params] = query.mock.calls[0] as [string, unknown[]];
		return { sql, params };
	};

	it('searches the index by the device when there is one', async () => {
		const { sql, params } = await sent([{ serverId: 'a', deviceId: 7 }], '2025-01-01T00:00:00Z');
		expect(sql).toContain('WHERE p.server_id = $1 AND p.deviceid = $2\n');
		expect(params.slice(0, 2)).toEqual(['a', 7]);
	});

	it('filters one walk for several, by pair, not by a join', async () => {
		const refs = [
			{ serverId: 'a', deviceId: 7 },
			{ serverId: 'b', deviceId: 8 }
		];
		const { sql, params } = await sent(refs, '2025-02-01T00:00:00Z');
		expect(sql).toContain('p.deviceid = ANY($2::bigint[])');
		expect(sql).toContain("p.server_id || ':' || p.deviceid = ANY($1::text[])");
		expect(sql).not.toMatch(/unnest|JOIN|SELECT s, d/);
		// The keys keep a/8 and b/7 out, which the ids alone would let in.
		expect(params.slice(0, 2)).toEqual([
			['a:7', 'b:8'],
			[7, 8]
		]);
	});
});
