import { describe, it, expect, vi, afterEach } from 'vitest';
import {
	createTrackTiles,
	fogDraws,
	fogFills,
	tileUnpacked,
	tileUrl,
	unpackingTile
} from '$lib/utils/trackTiles';

/** A server that answers when told to. */
function server() {
	const calls: {
		url: string;
		signal: AbortSignal;
		answer: (bytes: number[], status?: number, cacheControl?: string) => void;
		fail: (e: Error) => void;
	}[] = [];
	vi.stubGlobal(
		'fetch',
		(url: string, o: { signal: AbortSignal }) =>
			new Promise((resolve, reject) => {
				o.signal.addEventListener('abort', () => reject(o.signal.reason));
				calls.push({
					url,
					signal: o.signal,
					answer: (bytes, status = 200, cacheControl = 'private, max-age=3600') =>
						resolve({
							ok: status < 300,
							status,
							statusText: 'x',
							headers: new Headers({ 'Cache-Control': cacheControl }),
							arrayBuffer: () => Promise.resolve(new Uint8Array(bytes).buffer)
						}),
					fail: reject
				});
			})
	);
	return calls;
}

const read = (b: ArrayBuffer) => [...new Uint8Array(b)];

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('track tile store', () => {
	it('asks once for two and gives each its own copy, then and later', async () => {
		const calls = server();
		const tile = createTrackTiles();
		const [a, b] = [tile('/t'), tile('/t')];
		calls[0].answer([1, 2]);
		const [x, y] = [await a, await b];
		new Uint8Array(x)[0] = 9;
		structuredClone(y, { transfer: [y] });
		expect(read(await tile('/t'))).toEqual([1, 2]);
		expect(calls).toHaveLength(1);
	});

	it('keeps no answer that says no-store', async () => {
		const calls = server();
		const tile = createTrackTiles();
		const a = tile('/t');
		calls[0].answer([1], 200, 'no-store');
		expect(read(await a)).toEqual([1]);
		const b = tile('/t');
		expect(calls).toHaveLength(2);
		calls[1].answer([1, 2]);
		expect(read(await b)).toEqual([1, 2]);
		expect(read(await tile('/t'))).toEqual([1, 2]);
		expect(calls).toHaveLength(2);
	});

	it('goes on while one of two still wants the tile', async () => {
		const calls = server();
		const tile = createTrackTiles();
		const [one, two] = [new AbortController(), new AbortController()];
		const a = tile('/t', one.signal);
		const b = tile('/t', two.signal);
		one.abort();
		await expect(a).rejects.toMatchObject({ name: 'AbortError' });
		expect(calls[0].signal.aborted).toBe(false);
		calls[0].answer([3]);
		expect(read(await b)).toEqual([3]);
	});

	it('drops the request when both have aborted, and asks again afterwards', async () => {
		const calls = server();
		const tile = createTrackTiles();
		const [one, two] = [new AbortController(), new AbortController()];
		const gone = [tile('/t', one.signal), tile('/t', two.signal)].map((p) =>
			expect(p).rejects.toMatchObject({ name: 'AbortError' })
		);
		one.abort();
		two.abort();
		expect(calls[0].signal.aborted).toBe(true);
		const again = tile('/t');
		expect(calls).toHaveLength(2);
		calls[1].answer([4]);
		expect(read(await again)).toEqual([4]);
		await Promise.all(gone);
	});

	it('keeps an empty answer, and no failed one', async () => {
		const calls = server();
		const tile = createTrackTiles();
		const empty = tile('/empty');
		calls[0].answer([], 204);
		expect((await empty).byteLength).toBe(0);
		await tile('/empty');
		expect(calls).toHaveLength(1);

		const bad = [tile('/bad'), tile('/bad')];
		calls[1].answer([], 500);
		for (const p of bad) await expect(p).rejects.toMatchObject({ status: 500 });
		const down = tile('/bad');
		calls[2].fail(new TypeError('offline'));
		await expect(down).rejects.toThrow('offline');
		void tile('/bad');
		expect(calls).toHaveLength(4);
	});

	it('lets the least recently used go over its bound', async () => {
		const calls = server();
		// Room for two tiles of 100 bytes and their URLs.
		const tile = createTrackTiles(220);
		const get = async (url: string) => {
			const n = calls.length;
			const p = tile(url);
			if (calls.length > n) calls[n].answer(new Array(100).fill(0));
			await p;
			return calls.length > n;
		};
		await get('/a');
		await get('/b');
		expect(await get('/a')).toBe(false);
		await get('/c');
		expect(await get('/a')).toBe(false);
		expect(await get('/b')).toBe(true);
	});

	it('asks again for a tile older than the server lets one keep', async () => {
		vi.useFakeTimers();
		const calls = server();
		const tile = createTrackTiles();
		const a = tile('/t');
		calls[0].answer([1]);
		await a;
		vi.advanceTimersByTime(3_600_000);
		void tile('/t');
		expect(calls).toHaveLength(2);
	});
});

describe('a tile the points are unpacking', () => {
	const settled = async (p: Promise<void>) => {
		let is = false;
		void p.then(() => (is = true));
		await vi.advanceTimersByTimeAsync(0);
		return () => is;
	};

	it('is waited for until it is unpacked or has failed, and for 2 s at most', async () => {
		vi.useFakeTimers();
		await tileUnpacked('/none');
		for (const end of ['resolve', 'reject', 'hang'] as const) {
			let done = { resolve: () => {}, reject: () => {} };
			const work = new Promise<void>((resolve, reject) => {
				done = { resolve, reject: () => reject(new Error('no')) };
			});
			unpackingTile(`/${end}`, work).catch(() => {});
			const is = await settled(tileUnpacked(`/${end}`));
			expect(is()).toBe(false);
			if (end === 'hang') await vi.advanceTimersByTimeAsync(2000);
			else done[end]();
			await vi.advanceTimersByTimeAsync(0);
			expect(is()).toBe(true);
		}
	});
});

describe('a first view the fog fills', () => {
	const settled = async (p: Promise<void>) => {
		let is = false;
		void p.then(() => (is = true));
		await Promise.resolve();
		return () => is;
	};

	it('is waited for tile by tile, until drawn or given up', async () => {
		expect(tileUrl('/{z}/{x}/{y}?q', 3, 1, 2)).toBe('/3/1/2?q');
		expect(fogDraws('/t', '/a')).toBeUndefined();
		const fill = fogFills('/t');
		const [a, b] = [await settled(fogDraws('/t', '/a')!), await settled(fogDraws('/t', '/b')!)];
		fill.drew('/a');
		fill.drew('/c');
		await Promise.resolve();
		expect([a(), b()]).toEqual([true, false]);
		expect(fogDraws('/t', '/c')).toBeUndefined();
		fill.end();
		await Promise.resolve();
		expect(b()).toBe(true);
		expect(fogDraws('/t', '/d')).toBeUndefined();
	});
});
