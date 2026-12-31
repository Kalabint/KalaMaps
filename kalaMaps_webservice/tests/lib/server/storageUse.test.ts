import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const db = vi.hoisted(() => ({ kmQueryLong: vi.fn(), kmTransaction: vi.fn() }));
vi.mock('$lib/server/storage/kalamapsDb', () => db);
const warn = vi.hoisted(() => vi.fn());
vi.mock('$lib/logger', () => ({ logger: { warn } }));

const HEAD_DEBIAN = 'Filesystem     1024-blocks      Used Available Capacity Mounted on';
const DEBIAN = '/dev/nvme0n1p2   959863856 612000000 298991488      68% /var/lib/postgresql/data';
const HEAD_BUSYBOX = 'Filesystem           1024-blocks    Used Available Capacity Mounted on';
const BUSYBOX = '/dev/sda1              1000000  600000    350000  64% /';
const LONG = '//nas.example/share with a very long name 2000000 500000 1500000 25% /mnt/db data';

/** The module keeps an answer and has logged once: each test takes it afresh. */
const load = () => import('$lib/server/storage/storageUse');

/** The transaction's statements run against a client that answers `df` with these lines. */
let sent: string[];
const answers = (lines: string[]) =>
	db.kmTransaction.mockImplementation(async (fn) =>
		fn({
			query: async (sql: string) => {
				sent.push(sql);
				return { rows: lines.map((line) => ({ line })) };
			}
		})
	);

beforeEach(() => {
	vi.resetModules();
	vi.useFakeTimers();
	db.kmTransaction.mockReset();
	warn.mockReset();
	sent = [];
});
afterEach(() => vi.useRealTimers());

describe('parseDf', () => {
	it.each([
		['Debian', HEAD_DEBIAN, DEBIAN, 959863856, 612000000, 298991488],
		['BusyBox', HEAD_BUSYBOX, BUSYBOX, 1000000, 600000, 350000],
		['a long name with blanks', HEAD_DEBIAN, LONG, 2000000, 500000, 1500000]
	])('reads %s from its own columns', async (_what, head, line, size, used, free) => {
		const { parseDf } = await load();
		expect(parseDf([head, line])).toMatchObject({
			sizeBytes: size * 1024,
			usedBytes: used * 1024,
			freeBytes: free * 1024
		});
	});

	it('takes nothing from an answer it does not know', async () => {
		const { parseDf } = await load();
		expect(parseDf([HEAD_DEBIAN])).toBeNull();
		expect(parseDf(["df: '.': No such file or directory"])).toBeNull();
		expect(parseDf(['overlay 0 0 0 - /'])).toBeNull();
	});
});

describe('databaseDisk', () => {
	it('asks the database, and keeps the answer for a minute', async () => {
		const { databaseDisk, DF_SQL } = await load();
		answers([HEAD_BUSYBOX, BUSYBOX]);
		expect((await databaseDisk())?.usedPct).toBe(63.2);
		expect(sent).toContain(DF_SQL);
		vi.advanceTimersByTime(59_000);
		await databaseDisk();
		expect(db.kmTransaction).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(1000);
		await databaseDisk();
		expect(db.kmTransaction).toHaveBeenCalledTimes(2);
	});

	it('gives no disk where programs may not run, and says so once', async () => {
		const { databaseDisk } = await load();
		db.kmTransaction.mockRejectedValue(
			new Error('permission denied to COPY to or from an external program')
		);
		expect(await databaseDisk()).toBeNull();
		vi.advanceTimersByTime(60_000);
		expect(await databaseDisk()).toBeNull();
		expect(warn).toHaveBeenCalledTimes(1);
	});
});

describe('storageUse', () => {
	it('combines db size, grouped tables and the disk from one catalog query', async () => {
		const { storageUse, TABLE_SIZES_SQL } = await load();
		answers([HEAD_BUSYBOX, BUSYBOX]);
		db.kmQueryLong.mockImplementation(async (sql: string) =>
			sql.includes('pg_database_size')
				? { rows: [{ bytes: 5000 }] }
				: {
						rows: [
							{ name: 'km_positions', total_bytes: 4000, table_bytes: 3000, rows_est: 10 },
							{ name: 'scratch', total_bytes: 100, table_bytes: 100, rows_est: 1 }
						]
					}
		);
		const r = await storageUse();
		expect(r.dbBytes).toBe(5000);
		expect(r.core.map((t) => t.name)).toEqual(['km_positions']);
		expect(r.other.map((t) => t.name)).toEqual(['scratch']);
		expect(r.disk?.sizeBytes).toBe(1_024_000_000);
		expect(TABLE_SIZES_SQL).not.toMatch(/count\(/i);
	});
});
