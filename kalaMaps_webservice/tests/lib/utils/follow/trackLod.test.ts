import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LodTrackLoader, visibleSpanTs, zoomBracket, type TrackPoint } from '$lib/utils/follow/trackLod';

/**
 * Pins the tripshare live-edge fixes so none regress:
 *
 *  - append survives merges  -> WS fixes go into the coarse skeleton too, and an
 *                               inner response only replaces up to its own last
 *                               row. Before: every scrub/play/zoom inner fetch
 *                               rebuilt `current` from the page-load-era skeleton
 *                               and silently dropped everything received since.
 *  - no slice cap            -> MAX_LIVE_POINTS sliced the merged track to the
 *                               newest 5000; one zoom-15 inner load (~10k rows)
 *                               plus a single WS fix chopped off the old half of
 *                               the track.
 *  - never downgrade         -> zoom-out refetched the inner window at a coarser
 *                               LOD, discarding loaded detail from track + graph.
 *                               LOD levels nest, so keeping the fine superset is
 *                               always render-correct.
 *  - topUpTail               -> the WS only streams from "now" on and the DB
 *                               ingest trails it; nothing ever re-fetched the
 *                               live edge while the WS was healthy, so the span
 *                               between the load-time DB edge and the first WS
 *                               fix — and any WS outage — was a permanent hole.
 */

// Brackets mirroring km_tiers min_zoom boundaries (index rises with zoom).
const ZOOMS = [0, 5, 9, 10, 11, 12, 14, 18, 19];
const LC = ZOOMS.map((minZoom, i) => ({
	minZoom,
	maxZoom: i + 1 < ZOOMS.length ? ZOOMS[i + 1] : 24
}));

const P = (ts: number, alt = 100): TrackPoint => ({
	ts,
	lat: 60 + ts * 1e-12,
	lng: 13,
	speed: 10,
	course: 0,
	alt
});

const ts = (positions: TrackPoint[]) => positions.map((p) => p.ts);
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

type Call = { from: number; to: number; zoom: number };

function makeLoader(handler: (from: number, to: number, zoom: number) => TrackPoint[]) {
	const calls: Call[] = [];
	let latest: TrackPoint[] = [];
	const loader = new LodTrackLoader({
		layerConfig: LC,
		fetchWindow: async (from, to, zoom) => {
			calls.push({ from: from.getTime(), to: to.getTime(), zoom });
			return { positions: handler(from.getTime(), to.getTime(), zoom), detail: '' };
		},
		onData: (p) => {
			latest = p;
		}
	});
	return { loader, calls, latest: () => latest };
}

beforeEach(() => {
	vi.spyOn(Date, 'now').mockReturnValue(110_000_000);
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe('zoomBracket', () => {
	it('indexes rise with zoom', () => {
		expect(zoomBracket(LC, 4)).toBe(0);
		expect(zoomBracket(LC, 5)).toBe(1);
		expect(zoomBracket(LC, 15)).toBe(6);
		expect(zoomBracket(LC, 24)).toBe(LC.length);
	});
});

describe('appendLive vs merges', () => {
	it('appends survive an inner fetch whose window covers them but whose response does not', async () => {
		const skel = [P(0), P(50_000_000), P(100_000_000)];
		const fine = [P(98_000_000), P(99_000_000), P(100_000_000)];
		const { loader, latest } = makeLoader((from) => (from === 0 ? skel : fine));
		await loader.loadOverview(new Date(0), null);

		expect(loader.appendLive(P(100_500_000))).toBe(true);
		expect(loader.appendLive(P(101_000_000))).toBe(true);

		// Window [98M-24h, min(now, 98M+24h)] covers the appends; the response
		// (server: DB trails the WS) ends at 100M. Both appends must survive.
		loader.requestInner(98_000_000, 15);
		await flush();
		expect(ts(latest())).toEqual([
			0, 98_000_000, 99_000_000, 100_000_000, 100_500_000, 101_000_000
		]);
	});

	it('appends survive an inner fetch on a window far in the past', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(400_000_000);
		const skel = [P(0), P(100_000_000)];
		const fine = [P(1_000_000)];
		const { loader, latest } = makeLoader((_f, _t, zoom) => (zoom === 4 ? skel : fine));
		await loader.loadOverview(new Date(0), null);
		loader.appendLive(P(100_500_000));

		loader.requestInner(1_000_000, 15); // window ends 24 h after cursor, long before the append
		await flush();
		expect(ts(latest())).toContain(100_500_000);
	});

	it('out-of-order and duplicate fixes are rejected', async () => {
		const { loader } = makeLoader(() => [P(0), P(1000)]);
		await loader.loadOverview(new Date(0), null);
		expect(loader.appendLive(P(1000))).toBe(false);
		expect(loader.appendLive(P(500))).toBe(false);
		expect(loader.appendLive(P(1500))).toBe(true);
	});

	it('no slice cap: one append after a large load keeps the whole track', async () => {
		const big = Array.from({ length: 6000 }, (_, i) => P(i * 1000));
		const { loader, latest } = makeLoader(() => big);
		await loader.loadOverview(new Date(0), null);
		loader.appendLive(P(6_000_000));
		expect(latest().length).toBe(6001);
		expect(latest()[0].ts).toBe(0); // the old end is still there
	});
});

describe('visibleSpanTs', () => {
	const RECT = { west: 0, south: 0, east: 1, north: 1 };
	const at = (ts: number, lng: number, lat: number): TrackPoint => ({
		ts,
		lat,
		lng,
		speed: 0,
		course: 0,
		alt: 0
	});

	it('spans the points inside the rect', () => {
		const pos = [at(1, -2, 0.5), at(2, 0.2, 0.5), at(3, 0.8, 0.5), at(4, 3, 0.5)];
		// The entry/exit segments are visible too, so their outside endpoints count.
		expect(visibleSpanTs(pos, RECT)).toEqual({ fromTs: 1, toTs: 4 });
	});

	it('a criss-crossing segment with both endpoints outside still contributes', () => {
		const pos = [at(10, -5, 0.5), at(20, 5, 0.5)]; // straight through the rect
		expect(visibleSpanTs(pos, RECT)).toEqual({ fromTs: 10, toTs: 20 });
	});

	it('a segment passing on one side is rejected', () => {
		const pos = [at(10, -5, 2), at(20, 5, 2)]; // both north of the rect
		expect(visibleSpanTs(pos, RECT)).toBeNull();
	});

	it('nothing visible returns null', () => {
		expect(visibleSpanTs([at(1, -2, -2), at(2, -3, -3)], RECT)).toBeNull();
		expect(visibleSpanTs([], RECT)).toBeNull();
	});
});

describe('requestVisible', () => {
	const H24 = 24 * 60 * 60 * 1000;

	async function loaded() {
		const made = makeLoader(() => [P(0), P(100_000_000)]);
		await made.loader.loadOverview(new Date(0), null);
		made.loader.requestInner(100_000_000, 15); // window ends at "now", bracket 6
		await flush();
		return made;
	}

	it('no-ops when the span is covered at this-or-finer detail', async () => {
		const { loader, calls } = await loaded();
		const n = calls.length;
		loader.requestVisible(90_000_000, 100_000_000, 15); // same bracket, inside window
		loader.requestVisible(90_000_000, 100_000_000, 12); // coarser bracket, inside window
		// The sliver just past the inner window is raw tail/appends — already the
		// finest data, so it stays covered (slack), no refetch churn at LIVE.
		loader.requestVisible(90_000_000, 110_000_000 + 30_000, 15);
		await flush();
		expect(calls.length).toBe(n);
	});

	it('fetches when the zoom got finer even inside the covered span', async () => {
		const { loader, calls } = await loaded();
		loader.requestVisible(90_000_000, 100_000_000, 19);
		await flush();
		expect(calls[calls.length - 1]).toMatchObject({
			from: 90_000_000,
			to: 100_000_000,
			zoom: 19
		});
	});

	it('fetches an uncovered span at the current bracket', async () => {
		const { loader, calls } = await loaded();
		loader.requestVisible(1_000_000, 5_000_000, 15); // mid-track, outside the inner window
		await flush();
		expect(calls[calls.length - 1]).toMatchObject({ from: 1_000_000, to: 5_000_000, zoom: 15 });
	});

	it('clamps a wide span around its centre to two inner windows', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(400_000_000);
		const { loader, calls } = makeLoader(() => [P(0), P(390_000_000)]);
		await loader.loadOverview(new Date(0), null);
		loader.requestVisible(0, 390_000_000, 15); // far wider than 48 h
		await flush();
		const mid = 195_000_000;
		expect(calls[calls.length - 1]).toMatchObject({ from: mid - H24, to: mid + H24 });
	});
});

describe('topUpTail', () => {
	it('heals the gap after the freshest fetched row and keeps newer WS appends', async () => {
		// Overview ends at the load-time DB edge (100M). WS then delivers 100.5M
		// and 101M; the DB meanwhile ingested 100.2M/100.4M/100.6M (the load hole
		// plus a re-thin of 100.5M's span). The newest append (101M) outruns the DB.
		const skel = [P(0), P(100_000_000)];
		const tail = [P(100_200_000), P(100_400_000), P(100_600_000)];
		const { loader, calls, latest } = makeLoader((from) => (from === 0 ? skel : tail));
		await loader.loadOverview(new Date(0), null);
		loader.appendLive(P(100_500_000));
		loader.appendLive(P(101_000_000));

		loader.topUpTail();
		await flush();

		// from = min(now - 1h, lastServerTs) = lastServerTs = the overview edge.
		// Fetched at COARSE_ZOOM: the skeleton re-thins instead of accreting
		// bracket-LOD rows — the client memory bound for long-lived pages.
		expect(calls[calls.length - 1]).toMatchObject({
			from: 100_000_000,
			to: 110_000_000,
			zoom: 4
		});
		// Hole filled, in-span append replaced by the DB rows, newest append kept.
		expect(ts(latest())).toEqual([
			0, 100_000_000, 100_200_000, 100_400_000, 100_600_000, 101_000_000
		]);
	});

	it('re-syncs at least the last hour even when the fetched edge is fresher', async () => {
		const skel = [P(0), P(109_000_000)]; // edge 109M, now 110M, 1 h = 3.6M
		const { loader, calls } = makeLoader((from) => (from === 0 ? skel : []));
		await loader.loadOverview(new Date(0), null);
		loader.topUpTail();
		await flush();
		expect(calls[calls.length - 1].from).toBe(110_000_000 - 3_600_000);
	});

	it('an older mid-track inner fetch does not drag the re-sync point back', async () => {
		const skel = [P(0), P(100_000_000)];
		const { loader, calls } = makeLoader((_f, _t, zoom) =>
			zoom === 4 ? skel : zoom === 15 ? [P(40_000_000), P(41_000_000)] : []
		);
		await loader.loadOverview(new Date(0), null);
		loader.requestInner(40_000_000, 15); // response ends mid-track (41M)
		await flush();
		loader.topUpTail();
		await flush();
		expect(calls[calls.length - 1].from).toBe(100_000_000); // still the true edge
	});

	it('no-op for a fixed-window share and before the overview landed', async () => {
		const { loader, calls } = makeLoader(() => [P(0), P(1000)]);
		loader.topUpTail(); // nothing loaded yet
		await flush();
		expect(calls.length).toBe(0);
		await loader.loadOverview(new Date(0), new Date(1000)); // viewTo set → no live edge
		loader.topUpTail();
		await flush();
		expect(calls.length).toBe(1); // just the overview
	});

	it('does not downgrade the retained fine inner window in current', async () => {
		const skel = [P(0), P(100_000_000)];
		const fineRows = [P(96_000_000), P(97_000_000), P(98_000_000), P(99_000_000), P(100_000_000)];
		const tail = [P(98_000_000), P(100_200_000)]; // coarse re-thin overlapping fine + tail
		const { loader, calls, latest } = makeLoader((_f, _t, zoom) =>
			zoom === 15 ? fineRows : calls.length > 1 ? tail : skel
		);
		await loader.loadOverview(new Date(0), null);
		loader.requestInner(98_000_000, 15);
		await flush();
		loader.topUpTail();
		await flush();
		// The fine rows stay (never downgrade); only the span beyond them comes
		// from the coarse-zoom top-up.
		expect(ts(latest())).toEqual([
			0, 96_000_000, 97_000_000, 98_000_000, 99_000_000, 100_000_000, 100_200_000
		]);
	});

	it('an empty response leaves the track untouched', async () => {
		const skel = [P(0), P(100_000_000)];
		const { loader, latest } = makeLoader((from) => (from === 0 ? skel : []));
		await loader.loadOverview(new Date(0), null);
		loader.appendLive(P(100_500_000));
		loader.topUpTail();
		await flush();
		expect(ts(latest())).toEqual([0, 100_000_000, 100_500_000]);
	});
});
