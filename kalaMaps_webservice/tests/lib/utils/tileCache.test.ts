import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadTile } from '$lib/utils/tileCache';

/** A fetch whose answers are released by hand; `live` counts the unanswered ones. */
function heldFetch() {
	const held: { url: string; answer: (ok?: boolean) => void }[] = [];
	const state = { live: 0, most: 0, asked: [] as string[] };
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string) => {
			state.asked.push(url);
			state.most = Math.max(state.most, ++state.live);
			return new Promise((resolve) =>
				held.push({
					url,
					answer: (ok = true) => {
						state.live--;
						resolve({ ok, json: async () => [{ url }] });
					}
				})
			);
		})
	);
	/** Answer everything, also what is sent as a result, until nothing is left. */
	const drain = async () => {
		while (held.length > 0) {
			held.shift()!.answer();
			await new Promise((r) => setTimeout(r));
		}
	};
	return { held, state, drain };
}

let n = 0;
const urls = (count: number) => Array.from({ length: count }, () => `/tile/${n++}`);

afterEach(() => vi.unstubAllGlobals());

describe('loadTile', () => {
	it('keeps at most 8 requests in flight and still answers every caller', async () => {
		const f = heldFetch();
		const all = urls(50).map((u) => loadTile(u));
		expect(f.state.asked).toHaveLength(8);
		await f.drain();
		expect(f.state.most).toBe(8);
		expect(await Promise.all(all)).toHaveLength(50);
		expect(f.state.asked).toHaveLength(50);
	});

	it('sends one request for a URL asked twice, and none once it is cached', async () => {
		const f = heldFetch();
		const [u] = urls(1);
		const a = loadTile(u);
		const b = loadTile(u);
		await f.drain();
		expect(await a).toEqual([{ url: u }]);
		expect(await b).toEqual([{ url: u }]);
		expect(await loadTile(u)).toEqual([{ url: u }]);
		expect(f.state.asked).toEqual([u]);
	});

	it('never sends a waiting request whose callers have all withdrawn', async () => {
		const f = heldFetch();
		const busy = urls(8).map((u) => loadTile(u));
		const gone = new AbortController();
		const [left, kept] = urls(2);
		const a = loadTile(left, gone.signal);
		const b = loadTile(kept, gone.signal);
		void loadTile(kept); // a second caller still wants this one
		gone.abort();
		await f.drain();
		await Promise.all(busy);
		expect(await a).toBeNull();
		expect(await b).toEqual([{ url: kept }]);
		expect(f.state.asked).not.toContain(left);
		expect(f.state.asked).toContain(kept);
	});

	it('sends a tile on screen ahead of the waiting ones, also when it was already waiting', async () => {
		const f = heldFetch();
		void urls(8).map((u) => loadTile(u));
		const waiting = urls(3);
		for (const u of waiting) void loadTile(u);
		const [fresh] = urls(1);
		void loadTile(fresh, undefined, true);
		void loadTile(waiting[2], undefined, true);
		const before = f.state.asked.length;
		await f.drain();
		expect(f.state.asked.slice(before)).toEqual([waiting[2], fresh, waiting[0], waiting[1]]);
	});

	it('answers null for a failed request and does not cache it', async () => {
		const f = heldFetch();
		const [u] = urls(1);
		const a = loadTile(u);
		f.held.shift()!.answer(false);
		expect(await a).toBeNull();
		void loadTile(u);
		expect(f.state.asked).toEqual([u, u]);
		await f.drain();
	});

	it('sends spare tiles only when nothing else waits, two at a time', async () => {
		const f = heldFetch();
		const spare = urls(3);
		const [screen] = urls(1);
		const a = loadTile(screen);
		for (const u of spare) void loadTile(u, undefined, false, true);
		expect(f.state.asked).toEqual([screen]);
		f.held.shift()!.answer();
		await a;
		expect(f.state.asked).toEqual([screen, spare[0], spare[1]]);
		await f.drain();
		expect(f.state.asked).toHaveLength(4);
	});

	it('takes a withdrawn spare request off the queue and off the wire', async () => {
		const f = heldFetch();
		const [one, two, three] = urls(3);
		const ring = new AbortController();
		const all = [one, two, three].map((u) => loadTile(u, ring.signal, false, true));
		const signals = vi.mocked(fetch).mock.calls.map(([, init]) => init!.signal!);
		ring.abort();
		expect(signals.map((s) => s.aborted)).toEqual([true, true]);
		await f.drain();
		expect(await Promise.all(all)).toEqual([expect.anything(), expect.anything(), null]);
		expect(f.state.asked).not.toContain(three);
	});

	it('keeps a spare request that the screen has come to want', async () => {
		const f = heldFetch();
		const [one, two, three] = urls(3);
		const ring = new AbortController();
		for (const u of [one, two, three]) void loadTile(u, ring.signal, false, true);
		const flying = loadTile(one, undefined, true);
		const queued = loadTile(three, undefined, true);
		ring.abort();
		await f.drain();
		expect(await flying).toEqual([{ url: one }]);
		expect(await queued).toEqual([{ url: three }]);
	});
});
