import { describe, it, expect, vi, beforeEach } from 'vitest';

// A fake pg whose one pooled client records how it was released.
const h = vi.hoisted(() => ({
	queries: [] as string[],
	failOn: [] as string[],
	release: vi.fn()
}));

vi.mock('pg', () => {
	const client = {
		query: vi.fn(async (sql: string) => {
			h.queries.push(sql);
			const hit = h.failOn.find((f) => sql.startsWith(f));
			if (hit) throw new Error(`${hit} failed`);
			return { rows: [{ n: 1 }], rowCount: 1 };
		}),
		release: h.release,
		processID: 1
	};
	class Pool {
		on() {}
		query = async () => ({ rows: [{ n: 1 }], rowCount: 1 });
		connect = async () => client;
	}
	class Client {
		connect = async () => {};
		query = async () => ({ rows: [], rowCount: 1 });
		end = async () => {};
	}
	return { default: { Pool, Client } };
});

import { kmTransaction, kmQueryLong } from '$lib/server/storage/kalamapsDb';

beforeEach(() => {
	h.queries = [];
	h.failOn = [];
	h.release.mockReset();
});

describe('kmTransaction release', () => {
	it('returns the connection to the pool after a normal failure', async () => {
		await expect(
			kmTransaction(async () => {
				throw new Error('boom');
			})
		).rejects.toThrow('boom');
		expect(h.queries).toContain('ROLLBACK');
		expect(h.release).toHaveBeenCalledWith(undefined);
	});

	it('destroys the connection when ROLLBACK itself fails', async () => {
		h.failOn = ['ROLLBACK'];
		await expect(
			kmTransaction(async () => {
				throw new Error('boom');
			})
		).rejects.toThrow('boom'); // the caller still sees the original error
		expect(h.release).toHaveBeenCalledTimes(1);
		expect((h.release.mock.calls[0][0] as Error).message).toBe('ROLLBACK failed');
	});

	it('releases cleanly on success', async () => {
		await expect(kmTransaction(async () => 7)).resolves.toBe(7);
		expect(h.release).toHaveBeenCalledWith(undefined);
	});
});

describe('kmQueryLong release', () => {
	it('returns the connection to the pool after a normal failure', async () => {
		h.failOn = ['SELECT 1 FROM x'];
		await expect(kmQueryLong('SELECT 1 FROM x')).rejects.toThrow('failed');
		expect(h.queries).toContain('ROLLBACK');
		expect(h.release).toHaveBeenCalledWith(undefined);
	});

	it('destroys the connection when ROLLBACK itself fails', async () => {
		h.failOn = ['SELECT 1 FROM x', 'ROLLBACK'];
		await expect(kmQueryLong('SELECT 1 FROM x')).rejects.toThrow('failed');
		expect((h.release.mock.calls[0][0] as Error).message).toBe('ROLLBACK failed');
	});
});

describe('kmQueryLong jit options', () => {
	const begin = () => h.queries.find((q) => q.startsWith('BEGIN')) ?? '';

	it('adds no jit statement by default', async () => {
		await kmQueryLong('SELECT 1');
		expect(begin()).not.toMatch(/jit/);
	});

	it('jit: false emits jit = off', async () => {
		await kmQueryLong('SELECT 1', [], { jit: false });
		expect(begin()).toMatch(/SET LOCAL jit = off/);
	});

	it('jitAboveCost emits jit_above_cost in the BEGIN round trip', async () => {
		await kmQueryLong('SELECT 1', [], { jitAboveCost: 30_000_000 });
		expect(begin()).toMatch(/^BEGIN;.*; SET LOCAL jit_above_cost = 30000000$/);
	});

	it('jit: false wins over jitAboveCost', async () => {
		await kmQueryLong('SELECT 1', [], { jit: false, jitAboveCost: 30_000_000 });
		expect(begin()).toMatch(/SET LOCAL jit = off/);
		expect(begin()).not.toMatch(/jit_above_cost/);
	});

	it.each([1.5, -1, NaN, Infinity])('rejects jitAboveCost %s before touching the pool', async (n) => {
		await expect(kmQueryLong('SELECT 1', [], { jitAboveCost: n })).rejects.toThrow(RangeError);
		expect(h.queries).toEqual([]);
	});
});
