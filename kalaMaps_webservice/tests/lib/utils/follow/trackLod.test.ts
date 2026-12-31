import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	COARSE_ZOOM,
	LodTrackLoader,
	zoomBracket,
	type Rect,
	type TrackPoint
} from '$lib/utils/follow/trackLod';

/**
 * The loader holds a permanent coarse skeleton plus a bounded set of fine
 * bbox-keyed PATCHES and one bbox-less playhead patch (design:
 * track-lod-viewport-patches). These pin the invariants that model rests on:
 *
 *  - no deload            -> a viewport patch survives a disjoint refine; the old
 *                            single-window scheme replaced `this.fine` and lost it.
 *  - island merge         -> coarse inside a response's islands is replaced;
 *                            coarse BETWEEN islands is kept (excursions that leave
 *                            the bbox between visits keep their coarse rendering).
 *  - 2× coverage          -> the inflated patch covers small pans; a covered rect
 *                            is a no-op, a far pan refetches.
 *  - bracket floor        -> a bracket at/below the coarse bracket never fetches.
 *  - budget eviction      -> LRU patches degrade back to coarse past the budget;
 *                            eviction returns coverage, it never slices it (the
 *                            removed MAX_LIVE_POINTS bug).
 *  - subsumption direction-> a coarser wide patch never drops a finer one; a
 *                            finer patch drops a coarser covered one.
 *  - playhead exemption    -> the requestInner patch is never evicted.
 *  - generation guard      -> a viewport response from before a loadOverview is
 *                            dropped.
 *  - append survival       -> a WS append survives a later viewport remerge.
 *
 * Plus the still-relevant live-edge regressions (appendLive, topUpTail,
 * loadOverview reload) carried over from the window-scheme era.
 */

// Brackets mirroring km_tiers min_zoom boundaries (index rises with zoom).
const ZOOMS = [0, 5, 9, 10, 11, 12, 14, 18, 19];
const METRES = [4096, 2048, 512, 256, 128, 64, 32, 16, 8];
const LC = ZOOMS.map((minZoom, i) => ({
	minZoom,
	maxZoom: i + 1 < ZOOMS.length ? ZOOMS[i + 1] : 24,
	layerName: `${METRES[i]}m`
}));

// A point at ts; lat/lng are irrelevant to the ts-based merge, so a marker lng
// keeps fixtures readable. Speed/course/alt fixed.
const P = (ts: number, lng = 13): TrackPoint => ({
	ts,
	lat: 60,
	lng,
	speed: 10,
	course: 0,
	alt: 100
});

const ts = (positions: TrackPoint[]) => positions.map((p) => p.ts);
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

type Call = { from: number; to: number; zoom: number; bbox?: Rect };

function makeLoader(
	handler: (from: number, to: number, zoom: number, bbox?: Rect) => TrackPoint[],
	pointBudget?: number
) {
	const calls: Call[] = [];
	let latest: TrackPoint[] = [];
	let lastBase: TrackPoint[] = [];
	const loader = new LodTrackLoader({
		layerConfig: LC,
		pointBudget,
		fetchWindow: async (from, to, zoom, _signal, bbox) => {
			calls.push({ from: from.getTime(), to: to.getTime(), zoom, bbox });
			return { positions: handler(from.getTime(), to.getTime(), zoom, bbox), detail: '' };
		},
		onData: (p, _detail, base) => {
			latest = p;
			lastBase = base;
		}
	});
	return { loader, calls, latest: () => latest, base: () => lastBase };
}

// Rects far enough apart that neither's 2× inflation contains the other.
const rectAt = (west: number): Rect => ({ west, south: 60, east: west + 1, north: 60.5 });

beforeEach(() => {
	vi.spyOn(Date, 'now').mockReturnValue(200_000_000);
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

describe('requestVisible — patch model', () => {
	// Coarse skeleton every 10M ms; overview fetched at COARSE_ZOOM (no bbox).
	const skel = Array.from({ length: 21 }, (_, i) => P(i * 10_000_000));

	it('1: a disjoint refine does not deload the first patch', async () => {
		// bbox A (west ~0) returns an island near 15M; bbox B (west ~100) near 155M.
		const ptsA = [P(15_000_000), P(15_060_000), P(15_120_000)];
		const ptsB = [P(155_000_000), P(155_060_000), P(155_120_000)];
		const { loader, latest } = makeLoader((_f, _t, zoom, bbox) => {
			if (!bbox) return skel;
			return bbox.west < 50 ? ptsA : ptsB;
		});
		await loader.loadOverview(new Date(0), new Date(200_000_000));

		loader.requestVisible(rectAt(0), 15); // patch A
		await flush();
		expect(ts(latest())).toEqual(expect.arrayContaining(ts(ptsA)));

		loader.requestVisible(rectAt(100), 15); // disjoint patch B
		await flush();
		const out = ts(latest());
		// Both survive — B did not replace A.
		expect(out).toEqual(expect.arrayContaining(ts(ptsA)));
		expect(out).toEqual(expect.arrayContaining(ts(ptsB)));
	});

	it('2: island merge keeps coarse between islands and removes it inside', async () => {
		// Coarse every 1M ms, 0..20M. Response = two islands with a > 10 min gap.
		const coarse = Array.from({ length: 21 }, (_, i) => P(i * 1_000_000));
		const island1 = [P(2_000_000), P(2_020_000), P(2_040_000)];
		const island2 = [P(10_000_000), P(10_020_000), P(10_040_000)];
		const resp = [...island1, ...island2];
		const { loader, latest } = makeLoader((_f, _t, zoom, bbox) => (bbox ? resp : coarse));
		await loader.loadOverview(new Date(0), new Date(200_000_000));
		loader.requestVisible(rectAt(0), 15);
		await flush();

		const out = ts(latest());
		// Strictly ascending, no duplicate ts.
		for (let i = 1; i < out.length; i++) expect(out[i]).toBeGreaterThan(out[i - 1]);
		// Coarse between the islands survives (excursion keeps its coarse rendering).
		expect(out).toEqual(expect.arrayContaining([5_000_000, 7_000_000, 9_000_000]));
		// Coarse before / after survives.
		expect(out).toEqual(expect.arrayContaining([0, 1_000_000, 15_000_000, 20_000_000]));
		// Island interiors are present.
		expect(out).toEqual(expect.arrayContaining([2_020_000, 10_020_000]));
		// The coarse points AT island boundaries were replaced, not duplicated.
		expect(out.filter((t) => t === 2_000_000)).toHaveLength(1);
		expect(out.filter((t) => t === 10_000_000)).toHaveLength(1);
		// No coarse point survives strictly inside an island interval.
		expect(out).not.toContain(2_050_000); // (not a fixture point, sanity guard)
	});

	it('3: the same rect + zoom again is a no-op (2× inflation covers it)', async () => {
		const { loader, calls } = makeLoader((_f, _t, zoom, bbox) =>
			bbox ? [P(15_000_000)] : skel
		);
		await loader.loadOverview(new Date(0), new Date(200_000_000));
		loader.requestVisible(rectAt(0), 15);
		await flush();
		const n = calls.length;
		loader.requestVisible(rectAt(0), 15); // covered by the first (inflated) patch
		await flush();
		expect(calls.length).toBe(n);
	});

	it('4: a small pan stays covered, a far pan refetches', async () => {
		const { loader, calls } = makeLoader((_f, _t, zoom, bbox) =>
			bbox ? [P(15_000_000)] : skel
		);
		await loader.loadOverview(new Date(0), new Date(200_000_000));
		loader.requestVisible({ west: 10, south: 60, east: 11, north: 60.5 }, 15);
		await flush();
		const n = calls.length;
		// Inflated bbox is lng [9.5, 11.5]; a small pan stays inside.
		loader.requestVisible({ west: 10.2, south: 60, east: 11.2, north: 60.5 }, 15);
		await flush();
		expect(calls.length).toBe(n);
		// A far pan leaves the inflated bbox → refetch.
		loader.requestVisible({ west: 13, south: 60, east: 14, north: 60.5 }, 15);
		await flush();
		expect(calls.length).toBe(n + 1);
	});

	it('5: a bracket at/below the coarse bracket never fetches', async () => {
		const { loader, calls } = makeLoader((_f, _t, zoom, bbox) => (bbox ? [P(1)] : skel));
		await loader.loadOverview(new Date(0), new Date(200_000_000));
		const n = calls.length;
		loader.requestVisible(rectAt(0), COARSE_ZOOM); // bracket 0 == coarse bracket
		loader.requestVisible(rectAt(0), 4); // still bracket 0
		await flush();
		expect(calls.length).toBe(n);
	});

	it('6: LRU eviction returns a region to coarse past the budget', async () => {
		// Three disjoint patches, each 2 points; budget 4 fits two. Patch A's island
		// [9.95M,10.05M] contains the coarse point 10M, so while A is held 10M is
		// replaced; after A is evicted it returns and A's points leave.
		const coarse = [P(10_000_000), P(110_000_000), P(210_000_000)];
		const ptsA = [P(9_950_000), P(10_050_000)];
		const ptsB = [P(109_950_000), P(110_050_000)];
		const ptsC = [P(209_950_000), P(210_050_000)];
		const { loader, latest } = makeLoader((_f, _t, zoom, bbox) => {
			if (!bbox) return coarse;
			if (bbox.west < 50) return ptsA;
			if (bbox.west < 150) return ptsB;
			return ptsC;
		}, 4);
		await loader.loadOverview(new Date(0), new Date(300_000_000));

		loader.requestVisible(rectAt(0), 15); // A (lru oldest)
		await flush();
		loader.requestVisible(rectAt(100), 15); // B
		await flush();
		expect(ts(latest())).toEqual(expect.arrayContaining(ts(ptsA))); // still held
		loader.requestVisible(rectAt(200), 15); // C → total 6 > 4 → evict A
		await flush();

		const out = ts(latest());
		expect(out).not.toContain(9_950_000); // A's points gone
		expect(out).not.toContain(10_050_000);
		expect(out).toContain(10_000_000); // A's region coarse point returned
		expect(out).toEqual(expect.arrayContaining(ts(ptsB))); // B and C survive
		expect(out).toEqual(expect.arrayContaining(ts(ptsC)));
	});

	it('7: subsumption drops a coarser covered patch, never a finer one', async () => {
		// Both response points sit OFF the 10M coarse grid, so each patch's presence
		// is observable independent of the skeleton.
		const fine = [P(15_000_000)];
		const coarseWide = [P(90_500_000)];
		const { loader, latest } = makeLoader((_f, _t, zoom, bbox) => {
			if (!bbox) return skel;
			return zoom >= 18 ? fine : coarseWide;
		});
		await loader.loadOverview(new Date(0), new Date(200_000_000));

		// Fine patch over a small rect (zoom 18 → bracket 7).
		loader.requestVisible({ west: 10, south: 60, east: 10.2, north: 60.1 }, 18);
		await flush();
		// A WIDE rect containing it at a lower zoom (10 → bracket 3). Coarser arrival
		// must NOT drop the finer patch.
		loader.requestVisible({ west: 0, south: 55, east: 40, north: 65 }, 10);
		await flush();
		expect(ts(latest())).toEqual(expect.arrayContaining([15_000_000, 90_500_000]));

		// Now a finer patch (zoom 18) covering the wide coarse patch's bbox drops it.
		loader.requestVisible({ west: -5, south: 50, east: 45, north: 70 }, 18);
		await flush();
		const out = ts(latest());
		expect(out).toContain(15_000_000); // fine kept (returns `fine` at zoom 18)
		expect(out).not.toContain(90_500_000); // coarse-wide patch subsumed and dropped
	});

	it('8: the playhead patch is exempt from budget pressure', async () => {
		const inner = [P(50_000_000), P(50_060_000)];
		const ptsA = [P(15_000_000), P(15_060_000)];
		const ptsB = [P(115_000_000), P(115_060_000)];
		const { loader, latest } = makeLoader((_f, _t, zoom, bbox) => {
			if (!bbox) return zoom === COARSE_ZOOM ? skel : inner;
			return bbox.west < 60 ? ptsA : ptsB;
		}, 2);
		await loader.loadOverview(new Date(0), new Date(200_000_000));
		loader.requestInner(50_000_000, 15); // playhead patch (2 points, exempt)
		await flush();

		loader.requestVisible(rectAt(0), 15); // viewport patch A (2 pts, == budget)
		await flush();
		loader.requestVisible(rectAt(100), 15); // B → evicts A but not the playhead
		await flush();
		expect(ts(latest())).toEqual(expect.arrayContaining(ts(inner)));
	});

	it('9: a viewport response after a loadOverview is dropped (generation guard)', async () => {
		let releaseViewport!: (rows: TrackPoint[]) => void;
		const viewportPromise = new Promise<TrackPoint[]>((r) => (releaseViewport = r));
		const overview = [P(0), P(100_000_000)];
		const loader = new LodTrackLoader({
			layerConfig: LC,
			fetchWindow: async (_f, _t, _zoom, _signal, bbox) => ({
				positions: bbox ? await viewportPromise : overview,
				detail: ''
			}),
			onData: () => {}
		});
		await loader.loadOverview(new Date(0), new Date(200_000_000));
		loader.requestVisible(rectAt(0), 15); // viewport fetch hangs
		await loader.loadOverview(new Date(0), new Date(200_000_000)); // gen bump + abort
		releaseViewport([P(15_000_000)]); // stale response lands late
		await flush();
		expect(ts(loader.positions)).toEqual([0, 100_000_000]); // patch not merged
	});

	it('10: a live append survives a subsequent viewport remerge', async () => {
		const liveSkel = [P(0), P(100_000_000)];
		const { loader, latest } = makeLoader((_f, _t, zoom, bbox) =>
			bbox ? [P(15_000_000)] : liveSkel
		);
		await loader.loadOverview(new Date(0), null);
		loader.appendLive(P(100_500_000));

		loader.requestVisible(rectAt(0), 15); // remerge rebuilds current from coarse + patch
		await flush();
		expect(ts(latest())).toContain(100_500_000);
	});

	it('11: the emitted base is a stable ref across viewport patches, new ref on structural change', async () => {
		// The trip-summary deriveds key on this ref — if a viewport patch changed it,
		// they would re-run O(N) on every refine (the playback hitch this fix removes).
		const { loader, base } = makeLoader((_f, _t, _z, bbox) => (bbox ? [P(15_000_000)] : skel));
		await loader.loadOverview(new Date(0), null);
		const base0 = base();
		expect(base0.length).toBe(skel.length);

		loader.requestVisible(rectAt(0), 15); // viewport patch merges
		await flush();
		expect(base()).toBe(base0); // same coarse reference — summaries stay put

		loader.appendLive(P(210_000_000)); // structural: extends the skeleton
		expect(base()).not.toBe(base0); // new reference — summaries recompute
	});
});

describe('appendLive vs merges', () => {
	const skel = [P(0), P(50_000_000), P(100_000_000)];

	it('appends survive an inner fetch whose response ends before them', async () => {
		// The inner window [98M±24h] covers the appends; the response (DB trails the
		// WS) ends at 100M. The response's island ends there, so coarse past it —
		// the appends — survives.
		const fine = [P(98_000_000), P(98_500_000), P(99_000_000), P(99_500_000), P(100_000_000)];
		const { loader, latest } = makeLoader((_f, _t, zoom) => (zoom === COARSE_ZOOM ? skel : fine));
		await loader.loadOverview(new Date(0), null);
		expect(loader.appendLive(P(100_500_000))).toBe(true);
		expect(loader.appendLive(P(101_000_000))).toBe(true);

		loader.requestInner(98_000_000, 15);
		await flush();
		const out = ts(latest());
		expect(out).toEqual(expect.arrayContaining([100_500_000, 101_000_000]));
		// Coarse before the island is kept (50M sits outside [98M,100M]).
		expect(out).toContain(50_000_000);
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

describe('playhead window bookkeeping', () => {
	it('isOutsideInner reflects the claimed window; a failed fetch releases it', async () => {
		let fail = true;
		const skel = [P(0), P(100_000_000)];
		const { loader } = makeLoader((_f, _t, zoom) => {
			if (zoom === COARSE_ZOOM) return skel;
			if (fail) {
				fail = false;
				throw new Error('transient');
			}
			return [P(49_000_000), P(50_000_000), P(51_000_000)];
		});
		await loader.loadOverview(new Date(0), null);
		expect(loader.isOutsideInner(50_000_000)).toBe(true); // nothing claimed yet

		loader.requestInner(50_000_000, 15); // fetch #1 throws → claim released
		await flush();
		expect(loader.isOutsideInner(50_000_000)).toBe(true);

		loader.requestInner(50_000_000, 15); // fetch #2 succeeds → window claimed
		await flush();
		expect(loader.isOutsideInner(50_000_000)).toBe(false);
	});
});

describe('loadOverview reload', () => {
	it('drops an inner response that resolves after a newer loadOverview', async () => {
		let releaseInner!: (rows: TrackPoint[]) => void;
		const innerPromise = new Promise<TrackPoint[]>((r) => (releaseInner = r));
		const overview = [P(0), P(100_000_000)];
		const loader = new LodTrackLoader({
			layerConfig: LC,
			fetchWindow: async (_f, _t, zoom) => ({
				positions: zoom === COARSE_ZOOM ? overview : await innerPromise,
				detail: ''
			}),
			onData: () => {}
		});
		await loader.loadOverview(new Date(0), null);
		loader.requestInner(50_000_000, 15); // inner fetch hangs
		await loader.loadOverview(new Date(0), null); // gen bump + abort
		releaseInner([P(50_000_000)]); // stale response lands late
		await flush();
		expect(ts(loader.positions)).toEqual([0, 100_000_000]); // fine rows dropped
	});

	it('keeps live appends newer than the retry response (and an empty one)', async () => {
		let resp: TrackPoint[] = [P(0), P(100_000_000)];
		const { loader, latest } = makeLoader(() => resp);
		await loader.loadOverview(new Date(0), null);
		loader.appendLive(P(100_500_000));
		loader.appendLive(P(101_000_000));

		resp = [P(0), P(100_000_000)]; // retry: the DB still trails the WS at 100M
		await loader.loadOverview(new Date(0), null);
		expect(ts(latest())).toEqual([0, 100_000_000, 100_500_000, 101_000_000]);

		resp = []; // empty retry (share opened pre-trip): keep the appended track
		await loader.loadOverview(new Date(0), null);
		expect(ts(latest())).toEqual([0, 100_000_000, 100_500_000, 101_000_000]);
	});
});

describe('topUpTail', () => {
	it('heals the gap after the freshest fetched row and keeps newer WS appends', async () => {
		const skel = [P(0), P(100_000_000)];
		const tail = [P(100_200_000), P(100_400_000), P(100_600_000)];
		const { loader, calls, latest } = makeLoader((from) => (from === 0 ? skel : tail));
		await loader.loadOverview(new Date(0), null);
		loader.appendLive(P(100_500_000));
		loader.appendLive(P(101_000_000));

		loader.topUpTail();
		await flush();

		expect(calls[calls.length - 1]).toMatchObject({
			from: 100_000_000,
			to: 200_000_000,
			zoom: COARSE_ZOOM
		});
		expect(ts(latest())).toEqual([
			0, 100_000_000, 100_200_000, 100_400_000, 100_600_000, 101_000_000
		]);
	});

	it('an older mid-track inner fetch does not drag the re-sync point back', async () => {
		const skel = [P(0), P(100_000_000)];
		const { loader, calls } = makeLoader((_f, _t, zoom) =>
			zoom === COARSE_ZOOM ? skel : zoom === 15 ? [P(40_000_000), P(41_000_000)] : []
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

	it('a topUpTail does not downgrade the retained playhead patch', async () => {
		// Fine playhead detail 96M..100M; the coarse re-thin covers 98M..100.2M. The
		// playhead island keeps 96M..100M; only the span beyond it comes from coarse.
		const skel = [P(0), P(100_000_000)];
		const fineRows = [
			P(96_000_000),
			P(96_500_000),
			P(97_000_000),
			P(97_500_000),
			P(98_000_000),
			P(98_500_000),
			P(99_000_000),
			P(99_500_000),
			P(100_000_000)
		];
		const tail = [P(100_200_000)];
		let overviewDone = false;
		const { loader, latest } = makeLoader((_f, _t, zoom) => {
			if (zoom !== COARSE_ZOOM) return fineRows;
			if (!overviewDone) {
				overviewDone = true;
				return skel;
			}
			return tail;
		});
		await loader.loadOverview(new Date(0), null);
		loader.requestInner(98_000_000, 15);
		await flush();
		loader.topUpTail();
		await flush();
		const out = ts(latest());
		expect(out).toEqual(expect.arrayContaining([96_000_000, 98_500_000, 100_000_000]));
		expect(out).toContain(100_200_000); // healed tail beyond the island
	});
});

describe('seedOverview', () => {
	const seed = Array.from({ length: 21 }, (_, i) => P(i * 10_000_000));

	it('takes the given track as the skeleton without fetching, and patches refine it', async () => {
		const fine = [P(15_000_000), P(15_060_000), P(15_120_000)];
		const { loader, calls, latest, base } = makeLoader(() => fine);
		loader.seedOverview(seed, '128m', new Date(0), new Date(200_000_000));
		expect(calls).toHaveLength(0);
		expect(latest()).toBe(seed);
		expect(base()).toBe(seed);

		loader.requestVisible(rectAt(0), 15);
		await flush();
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({ from: 0, to: 200_000_000 });
		expect(ts(latest())).toEqual(expect.arrayContaining([...ts(fine), 0, 200_000_000]));
		expect(base()).toBe(seed);
	});

	it('drops a viewport response started before the seed', async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => (release = r));
		const late = [P(15_000_000)];
		const calls: Call[] = [];
		let latest: TrackPoint[] = [];
		const loader = new LodTrackLoader({
			layerConfig: LC,
			fetchWindow: async (from, to, zoom, _signal, bbox) => {
				calls.push({ from: from.getTime(), to: to.getTime(), zoom, bbox });
				if (bbox) await gate;
				return { positions: bbox ? late : seed, detail: '' };
			},
			onData: (p) => (latest = p)
		});
		await loader.loadOverview(new Date(0), new Date(200_000_000));
		loader.requestVisible(rectAt(0), 15);
		const other = [P(1), P(2)];
		loader.seedOverview(other, '128m', new Date(0), new Date(10));
		release();
		await flush();
		expect(latest).toBe(other);
	});
});

// Playback frame by frame against a server with a fixed answer time.
describe('maybeAdvance: detail ahead of the playhead', () => {
	const MIN = 60_000;
	const HOUR = 60 * MIN;
	const DAY = 24 * HOUR;
	const FRAME = 100; // wall ms
	const START = 1_000 * DAY;

	type Served = { detail: string; fail?: boolean };

	function player(opts: {
		spanMs: number;
		serve: (zoom: number, spanMs: number) => Served;
		latencyMs?: number;
		/** Recorded fixes; a fix a minute over the whole span by default. */
		track?: number[];
	}) {
		const track =
			opts.track ?? Array.from({ length: opts.spanMs / MIN + 1 }, (_, i) => START + i * MIN);
		// The skeleton: every tenth minute and both sides of each gap.
		const skeleton = track
			.filter(
				(x, i) =>
					x % (10 * MIN) === START % (10 * MIN) ||
					!(x - track[i - 1] <= MIN && track[i + 1] - x <= MIN)
			)
			.map((x) => P(x));
		let clock = START + 100 * DAY; // the window is in the past
		vi.spyOn(Date, 'now').mockImplementation(() => clock);
		const requests: { at: number; from: number; to: number; zoom: number }[] = [];
		const due: { at: number; answer: () => void }[] = [];
		const loader = new LodTrackLoader({
			layerConfig: LC,
			fetchWindow: (from, to, zoom) => {
				const [f, t] = [from.getTime(), to.getTime()];
				requests.push({ at: clock, from: f, to: t, zoom });
				const served = opts.serve(zoom, t - f);
				const positions = track.filter((x) => x >= f && x <= t).map((x) => P(x));
				return new Promise((resolve, reject) =>
					due.push({
						at: clock + (opts.latencyMs ?? 1300),
						answer: () =>
							served.fail
								? reject(new Error('transient'))
								: resolve({ positions, detail: served.detail })
					})
				);
			},
			onData: () => {}
		});
		const step = async () => {
			clock += FRAME;
			for (let i = 0; i < due.length; ) {
				if (due[i].at <= clock) due.splice(i, 1)[0].answer();
				else i++;
			}
			await flush();
		};
		return {
			loader,
			skeleton,
			requests,
			step,
			now: () => clock,
			// The skeleton, then the window the page asks at the fitted zoom.
			async load(fitZoom: number) {
				const { detail } = opts.serve(COARSE_ZOOM, opts.spanMs);
				loader.seedOverview(skeleton, detail, new Date(START), new Date(START + opts.spanMs));
				loader.requestInner(START, fitZoom);
				for (let i = 0; i < 20; i++) await step();
			},
			/** Play `wallMs`; `seen` gets the playhead and the wall time into the run. */
			async play(
				fromTs: number,
				zoom: number,
				speed: number,
				wallMs: number,
				seen: (ts: number, atMs: number) => void = () => {}
			) {
				let ts = fromTs;
				for (let at = 0; at < wallMs; at += FRAME) {
					loader.maybeAdvance(ts, zoom, speed);
					seen(ts, at);
					await step();
					ts += FRAME * speed;
				}
				return ts;
			}
		};
	}

	/** The server of the fault: overview stepped down, windows as their zoom says. */
	const longLink = (zoom: number, spanMs: number): Served => {
		if (spanMs > 3 * DAY) return { detail: '2048m' };
		return { detail: zoom >= 14 ? '32m' : '2048m' };
	};
	// Fine detail under the playhead: a held fix within a minute on either side (the
	// skeleton of these runs holds one every ten).
	const fineAt = (loader: LodTrackLoader, ts: number) =>
		loader.positions.some((p) => p.ts <= ts && ts - p.ts < MIN) &&
		loader.positions.some((p) => p.ts >= ts && p.ts - ts < MIN);

	it('23 days at 60x, zoomed in: detail stays under the playhead, few requests', async () => {
		const run = player({ spanMs: 23 * DAY, serve: longLink });
		await run.load(7);
		const from = START + 2 * DAY;
		run.loader.requestInner(from, 7); // Play from there, still zoomed out
		for (let i = 0; i < 20; i++) await run.step();
		const before = run.requests.length;
		const missed: number[] = [];
		await run.play(from, 14, 60, 60_000, (ts, atMs) => {
			if (atMs >= 5000 && !fineAt(run.loader, ts)) missed.push(atMs);
		});
		expect(missed).toEqual([]);
		const asked = run.requests.slice(before);
		expect(asked).toHaveLength(2);
		for (const r of asked) expect(r.to - r.from).toBe(120 * MIN);
	});

	it('a one-day link held at 32 m makes no further request', async () => {
		// The overview at 32 m; the window of the fitted zoom comes coarser.
		const run = player({
			spanMs: DAY,
			serve: (zoom) => ({ detail: zoom === COARSE_ZOOM || zoom >= 14 ? '32m' : '128m' })
		});
		await run.load(11);
		const before = run.requests.length;
		await run.play(START, 14, 60, 60_000);
		expect(run.requests).toHaveLength(before);
		// The coarser window replaces nothing of the finer skeleton.
		expect(ts(run.loader.positions)).toEqual(expect.arrayContaining([START, START + DAY]));
	});

	it('a stepped-down answer is not asked for again', async () => {
		const run = player({ spanMs: 23 * DAY, serve: () => ({ detail: '2048m' }) });
		// Skeleton coarser than the step-down, so the window is what is judged.
		run.loader.seedOverview(
			run.skeleton,
			'4096m',
			new Date(START),
			new Date(START + 23 * DAY)
		);
		await run.play(START, 14, 1, 30_000);
		expect(run.requests).toHaveLength(1);
	});

	it('a failed request is retried after a pause and claims nothing', async () => {
		let fail = false;
		const run = player({
			spanMs: 23 * DAY,
			serve: (zoom, span) => ({ ...longLink(zoom, span), fail }),
			latencyMs: 200
		});
		await run.load(7);
		const before = run.requests.length;
		const away = START + 10 * DAY;
		fail = true;
		await run.play(away, 14, 60, 12_000);
		const failed = run.requests.slice(before);
		expect(failed).toHaveLength(3);
		expect(failed[1].at - failed[0].at).toBeGreaterThanOrEqual(5000);
		expect(run.loader.isOutsideInner(away + 12_000 * 60)).toBe(true);
		expect(run.loader.isOutsideInner(START)).toBe(false); // the held window stands
		fail = false;
		const at = await run.play(away + 12_000 * 60, 14, 60, 8000);
		expect(fineAt(run.loader, at)).toBe(true);
	});

	it('a jump asks around the new place and drops the request in flight', async () => {
		const run = player({ spanMs: 23 * DAY, serve: longLink });
		await run.load(14);
		const before = run.requests.length;
		const to = START + 15 * DAY;
		expect(run.loader.isOutsideInner(to)).toBe(true);
		run.loader.requestInner(START + 5 * DAY, 14);
		run.loader.requestInner(to, 14);
		expect(run.loader.isOutsideInner(to)).toBe(false);
		await run.play(to, 14, 60, 3000);
		// The two jumps, and one more as play starts: the jump knew no speed yet.
		expect(run.requests).toHaveLength(before + 3);
		expect(run.requests[before + 1]).toMatchObject({ from: to - 30 * MIN, to: to + 30 * MIN });
		expect(fineAt(run.loader, to)).toBe(true);
	});

	it.each([1300, 50])(
		'recording gaps: one request for the far end, answers after %i ms',
		async (latencyMs) => {
			// Three drives of 2 h, with a stand of 10 h and one of 3 days between them.
			const drives = [0, 12 * HOUR, 14 * HOUR + 3 * DAY].map((at) => ({
				from: START + at,
				to: START + at + 2 * HOUR
			}));
			const track = drives.flatMap((d) =>
				Array.from({ length: 121 }, (_, i) => d.from + i * MIN)
			);
			const end = drives[2].to;
			const run = player({ spanMs: end - START, serve: longLink, latencyMs, track });
			await run.load(14);

			// The playback clock: a segment over a minute is crossed in 15 s at most.
			const perGap = [0, 0];
			const missed: number[] = [];
			let at = START;
			for (let frame = 0; at < end && frame < 20_000; frame++) {
				const before = run.requests.length;
				run.loader.maybeAdvance(at, 14, 60);
				const gap = [0, 1].find((g) => at >= drives[g].to && at < drives[g + 1].from);
				if (gap !== undefined) perGap[gap] += run.requests.length - before;
				else if (!fineAt(run.loader, at)) missed.push((at - START) / MIN);
				const pts = run.loader.positions;
				const i = pts.findLastIndex((p) => p.ts <= at);
				const seg = pts[i + 1].ts - pts[i].ts;
				const rate = seg > MIN ? Math.max(60, seg / 15_000) : 60;
				await run.step();
				at += FRAME * rate;
			}
			expect(at).toBeGreaterThanOrEqual(end);
			expect(Math.max(...perGap), `requests per gap: ${perGap}`).toBeLessThanOrEqual(2);
			expect(missed).toEqual([]);
			// Back before the held window, with recorded track in between: asked again.
			const before = run.requests.length;
			run.loader.maybeAdvance(START + HOUR, 14, 60);
			expect(run.requests).toHaveLength(before + 1);
		},
		20_000 // thousands of simulated frames
	);

	it('a window cut at the live edge is not asked again every answer', async () => {
		let clock = START + DAY;
		vi.spyOn(Date, 'now').mockImplementation(() => clock);
		const { loader, calls } = makeLoader(() => [P(START), P(START + DAY)]);
		await loader.loadOverview(new Date(START), null);
		for (let i = 0; i < 100; i++) {
			loader.maybeAdvance(clock - MIN, 14, 1);
			clock += 1000;
			await flush();
		}
		expect(calls).toHaveLength(2); // the overview and one window
		// A gap whose far end is at the edge: the held window has it.
		for (let i = 0; i < 100; i++) {
			loader.maybeAdvance(START + MIN, 14, 1);
			clock += 1000;
			await flush();
		}
		expect(calls).toHaveLength(2);
	});
});

describe('refineView', () => {
	const bounds = { getWest: () => 0, getSouth: () => 60, getEast: () => 3, getNorth: () => 64 };

	it('asks for the view and gives its gate, once there is a track', async () => {
		const { loader, calls } = makeLoader(() => [P(1), P(2)]);
		expect(loader.refineView(bounds, 15, 7)).toBe(7);
		await loader.loadOverview(new Date(0), new Date(1000));
		expect(loader.refineView(bounds, 15, Infinity)).toBe(10);
		await flush();
		expect(calls).toHaveLength(2);
		expect(calls[1].bbox).toBeDefined();
	});
});

describe('requestVisible', () => {
	const view = { west: 0, south: 60, east: 3, north: 64 };

	it('resolves once its patch is in, and at once where nothing is read', async () => {
		const { loader, calls } = makeLoader(() => [P(1), P(2)]);
		await loader.requestVisible(view, 15);
		expect(calls).toHaveLength(0);
		await loader.loadOverview(new Date(0), new Date(1000));
		await loader.requestVisible(view, 15);
		expect(calls).toHaveLength(2);
		await loader.requestVisible(view, 15);
		expect(calls).toHaveLength(2);
	});
});
