import { describe, expect, it, vi } from 'vitest';
import type * as maplibregl from 'maplibre-gl';
import {
	CoarseHold,
	holdCoarse,
	tilesAhead,
	type Place,
	type TileHolder,
	type TileXY
} from '$lib/utils/follow/coarseHold';

// MapLibre's own classes, so an upgrade that moves what the hold wraps fails here. A computed
// path, or the type check follows it into MapLibre.
const TILE_SOURCE = '../../../../node_modules/maplibre-gl/src/tile';
const { TileManager } = await import(/* @vite-ignore */ `${TILE_SOURCE}/tile_manager.ts`);
const { InViewTiles } = await import(/* @vite-ignore */ `${TILE_SOURCE}/tile_manager_in_view_tiles.ts`);
const { TileCache } = await import(/* @vite-ignore */ `${TILE_SOURCE}/tile_cache.ts`);
const { Tile } = await import(/* @vite-ignore */ `${TILE_SOURCE}/tile.ts`);
const { OverscaledTileID } = await import(/* @vite-ignore */ `${TILE_SOURCE}/tile_id.ts`);

// Which tiles a view takes is the test's to say, not the camera maths'.
vi.mock('../../../../node_modules/maplibre-gl/src/geo/projection/covering_tiles', async (original) => ({
	...(await original<object>()),
	coveringTiles: (t: { view: () => unknown[] }) => t.view(),
	coveringZoomLevel: () => 15
}));

interface Id {
	key: string;
	canonical: { z: number; x: number; y: number };
	scaledTo(z: number): Id;
}

/** A z14 tile as the view asks for it at map zoom 15. */
const fine = (x: number, y = 5760): Id => new OverscaledTileID(15, 0, 14, x, y);
const name = (id: Id) => `${id.canonical.z}/${id.canonical.x}/${id.canonical.y}`;
/** The z12 name of the tile at x, y. */
const coarse = (x: number, y = 1440) => `12/${x}/${y}`;

describe('holdCoarse', () => {
	/** MapLibre's TileManager with a source whose requests the test answers. */
	const setup = () => {
		type Loading = { tileID: Id; state: string };
		const asked: { tile: Loading; done: () => void; fail: (err: Error) => void }[] = [];
		const upload = vi.spyOn(Tile.prototype, 'upload').mockImplementation(() => {});
		const cache = Object.create(TileManager.prototype);
		Object.assign(cache, {
			_source: {
				type: 'vector',
				tileSize: 512,
				minzoom: 0,
				maxzoom: 14,
				reparseOverscaled: true,
				fire: () => {},
				loadTile: (tile: Loading) =>
					new Promise<void>((done, fail) => asked.push({ tile, done, fail })),
				abortTile: () => {},
				unloadTile: () => {}
			},
			_sourceLoaded: true,
			_inViewTiles: new InViewTiles(),
			_timers: {},
			_state: { initializeTileState: () => {}, coalesceChanges: () => {} },
			_maxTileCacheSize: null,
			_maxTileCacheZoomLevels: 5,
			used: true,
			map: { _fadeDuration: 0, cancelPendingTileRequestsWhileZooming: true, style: {} }
		});
		cache._outOfViewCache = new TileCache(0, cache._unloadTile.bind(cache));

		let view: Id[] = [];
		const camera = { center: { lng: 8 }, width: 412, height: 890, view: () => view };
		const world = { wraps: false };
		/** The request's answer has gone through the manager once this settles. */
		const settle = () => new Promise((r) => setTimeout(r));
		/** One MapLibre update with this view. */
		const look = (...ids: Id[]) => {
			view = ids;
			cache.update(camera, world);
		};
		const sent = () => asked.map((a) => name(a.tile.tileID));
		const answer = async (which: string, err?: Error) => {
			const { tile, done, fail } = asked.find((a) => name(a.tile.tileID) === which)!;
			if (err) fail(err);
			else {
				tile.state = 'loaded';
				done();
			}
			await settle();
		};
		const drawn = () =>
			cache
				.getRenderableIds()
				.map((key: string) => name(cache._inViewTiles.getTileById(key).tileID));
		const held = () => (cache._inViewTiles.getAllTiles() as { tileID: Id }[]).map((t) => t.tileID);
		let ahead: TileXY[] = [];
		const hold = () => holdCoarse(cache as TileHolder, 12, () => ahead);
		const setAhead = (...tiles: TileXY[]) => (ahead = tiles);
		return { cache, look, sent, answer, drawn, held, hold, setAhead, upload };
	};

	it('asks for coarse tiles first, two at a time, then a few fine ones', async () => {
		const { look, sent, answer, hold, setAhead } = setup();
		setAhead([2131, 1440], [2132, 1440]);
		hold();
		const view = [8520, 8521, 8522, 8523, 8524, 8525].map((x) => fine(x));
		look(...view);
		// The view's own ancestors, then the way ahead.
		expect(sent()).toEqual([coarse(2130), coarse(2131)]);
		await answer(coarse(2130));
		expect(sent()).toEqual([coarse(2130), coarse(2131), coarse(2132)]);
		await answer(coarse(2131));
		await answer(coarse(2132));
		expect(sent().slice(3)).toEqual(['14/8520/5760', '14/8521/5760', '14/8522/5760', '14/8523/5760']);
		await answer('14/8520/5760');
		expect(sent().slice(7)).toEqual(['14/8524/5760']);
	});

	it('keeps a tile of the way ahead undrawn and not uploaded until the view lacks its fine ones', async () => {
		const { cache, look, answer, drawn, hold, setAhead, upload } = setup();
		setAhead([2131, 1440]);
		hold();
		look(fine(8520));
		await answer(coarse(2130));
		await answer(coarse(2131));
		look(fine(8520));
		expect(drawn()).toEqual([coarse(2130)]);
		upload.mockClear();
		for (const tile of cache._inViewTiles.getAllTiles() as { upload(c: unknown): void }[])
			tile.upload({});
		// The view's coarse and fine tile, not the one ahead.
		expect(upload).toHaveBeenCalledTimes(2);

		look(fine(8524));
		expect(drawn()).toEqual([coarse(2131)]);
	});

	it('asks for no new fine tile while the view lacks a coarse one', async () => {
		const { look, sent, answer, hold } = setup();
		hold();
		const view = [8520, 8521, 8522, 8523, 8524].map((x) => fine(x));
		look(...view);
		await answer(coarse(2130));
		await answer(coarse(2131));
		// The view moves on to where its z12 tile is not in yet.
		look(...view, fine(8528));
		const before = sent().length;
		await answer('14/8520/5760');
		expect(sent()).toHaveLength(before);
		await answer(coarse(2132));
		expect(sent().slice(before)).toEqual(['14/8524/5760']);
	});

	it('does not hold the fine tiles back for a coarse one further ahead', async () => {
		const { look, sent, answer, hold, setAhead } = setup();
		hold();
		const view = [8520, 8521, 8522, 8523, 8524].map((x) => fine(x));
		look(...view);
		await answer(coarse(2130));
		await answer(coarse(2131));
		setAhead([2140, 1440]);
		look(...view);
		const before = sent().length;
		await answer('14/8520/5760');
		expect(sent().slice(before)).toEqual(['14/8524/5760']);
	});

	it('goes on with the fine tiles when a coarse one errors', async () => {
		const { look, sent, answer, hold } = setup();
		hold();
		look(fine(8520));
		await answer(coarse(2130), new Error('offline'));
		expect(sent()).toEqual([coarse(2130), '14/8520/5760']);
	});

	it('never asks for a tile the camera left while it waited', async () => {
		const { look, sent, answer, hold } = setup();
		hold();
		look(fine(8520));
		look(fine(8540));
		await answer(coarse(2135));
		expect(sent()).toEqual([coarse(2130), coarse(2135), '14/8540/5760']);
	});

	it('sends what waits and drops the way ahead on release', async () => {
		const { cache, look, sent, held, hold, setAhead } = setup();
		setAhead([2150, 1440]);
		const release = hold()!;
		look(fine(8520));
		release();
		expect(sent()).toContain('14/8520/5760');
		look(fine(8520), fine(8524));
		expect(sent().at(-1)).toBe('14/8524/5760');
		expect(held().map(name).sort()).toEqual(['14/8520/5760', '14/8524/5760']);
		expect(Object.hasOwn(cache, '_loadTile')).toBe(false);
		expect(Object.hasOwn(cache, 'update')).toBe(false);
		expect(Object.hasOwn(cache._inViewTiles, 'isIdRenderable')).toBe(false);
	});

	it('leaves a MapLibre without the methods alone', async () => {
		expect(holdCoarse(undefined, 12, () => [])).toBeNull();
		expect(holdCoarse({} as TileHolder, 12, () => [])).toBeNull();
	});
});

describe('tilesAhead', () => {
	// At 47 N a z12 tile is 0.0879 degrees of longitude, some 6.7 km.
	const TILE = 360 / 4096;
	const lng = (x: number) => -180 + (x + 0.5) * TILE;
	/** Fixes a minute of track apart, one z12 tile each: 6.7 km a minute. */
	const track = (...xy: [x: number, lat: number][]): Place[] =>
		xy.map(([x, lat], i) => ({ ts: i * 60_000, lat, lng: lng(x) }));
	const cols = (tiles: TileXY[]) => tiles.map(([x]) => x);
	const row = tilesAhead(track([2130, 47], [2131, 47]), 0, 60, true, 12, 1)[0][1];
	const east = track([2130, 47], [2131, 47], [2132, 47], [2133, 47], [2134, 47]);

	it('lists the tiles of the next seconds of wall time, in driving order', () => {
		// At 60x a minute of track takes a second.
		expect(cols(tilesAhead(east, 0, 60, true, 12, 500, 2))).toEqual([2130, 2131, 2132]);
		expect(cols(tilesAhead(east, 0, 120, true, 12, 500, 2))).toEqual([2130, 2131, 2132, 2133, 2134]);
		expect(cols(tilesAhead(east, 60_000, 60, true, 12, 500, 1))).toEqual([2131, 2132]);
	});

	it('takes the neighbours within the radius', () => {
		const tiles = tilesAhead(east, 0, 60, true, 12, 4000, 0.001);
		expect(new Set(cols(tiles))).toEqual(new Set([2129, 2130, 2131]));
		expect(new Set(tiles.map(([, y]) => y)).size).toBeGreaterThan(1);
	});

	it('follows a bend', () => {
		const north = 47 + 2 * TILE * Math.cos((47 * Math.PI) / 180);
		const tiles = tilesAhead(track([2130, 47], [2132, 47], [2132, north]), 0, 60, true, 12, 500);
		expect(tiles[0]).toEqual([2130, row]);
		expect(tiles).toContainEqual([2132, row]);
		expect(tiles.at(-1)).toEqual([2132, row - 2]);
		expect(tiles).not.toContainEqual([2130, row - 2]);
	});

	it('lists a road driven twice once', () => {
		const back = track([2130, 47], [2132, 47], [2130, 47]);
		expect(cols(tilesAhead(back, 0, 60, true, 12, 500))).toEqual([2130, 2131, 2132]);
	});

	it('ends with the track', () => {
		expect(cols(tilesAhead(east, 200_000, 60, true, 12, 500))).toEqual([2133, 2134]);
		expect(cols(tilesAhead(east, 240_000, 60, true, 12, 500))).toEqual([2134]);
		expect(tilesAhead([], 0, 60, true, 12, 500)).toEqual([]);
	});

	it('counts a data gap at the pace playback crosses it', () => {
		const gap = [...track([2130, 47]), { ts: 3_600_000, lat: 47, lng: lng(2134) }];
		// An hour of gap takes 15 s of playback, or 60 s when gaps are not skipped.
		expect(tilesAhead(gap, 0, 60, true, 12, 500, 15)).toHaveLength(5);
		expect(tilesAhead(gap, 0, 60, false, 12, 500, 15)).toHaveLength(2);
	});

	it('ends the list at 48 tiles, in driving order', () => {
		const long = track(...Array.from({ length: 100 }, (_, i): [number, number] => [2130 + i, 47]));
		expect(cols(tilesAhead(long, 0, 60, true, 12, 500, 1000))).toEqual(
			Array.from({ length: 48 }, (_, i) => 2130 + i)
		);
	});

	it('asks across a 5,000 km gap only for where it ends', () => {
		// Some 66 degrees of longitude in an hour without a fix, then on by the road.
		const flight: Place[] = [
			{ ts: 0, lat: 47, lng: lng(2130) },
			{ ts: 3_600_000, lat: 47, lng: lng(2880) },
			{ ts: 3_660_000, lat: 47, lng: lng(2881) }
		];
		const started = performance.now();
		// The gap takes 15 s of playback: its end is not yet within 5 s, and nothing on the way counts.
		expect(tilesAhead(flight, 0, 60, true, 12, 500)).toEqual([]);
		expect(cols(tilesAhead(flight, 3_000_000, 60, true, 12, 500))).toEqual([2880, 2881]);
		expect(performance.now() - started).toBeLessThan(100);
	});
});

describe('CoarseHold', () => {
	const setup = (tiles = 'https://tiles.example/{z}/{x}/{y}.pbf', maxzoom = 14) => {
		// The methods sit on a prototype, as TileManager's do.
		const cache = Object.assign(
			Object.create({
				update: vi.fn(),
				_addTile: () => {},
				_updateRetainedTiles: () => ({}),
				_loadTile: () => {}
			}),
			{ _inViewTiles: { isIdRenderable: () => true, getAllTiles: () => [] } }
		);
		const view = { zoom: 15 };
		const map = {
			getZoom: () => view.zoom,
			getCenter: () => ({ lat: 47, lng: 8 }),
			getContainer: () => ({ clientWidth: 412, clientHeight: 890 }),
			getStyle: () => ({ sources: { base: { type: 'vector' } } }),
			getSource: () => ({ tiles: [tiles], maxzoom }),
			style: { tileManagers: { base: cache } } as unknown,
			triggerRepaint: () => {}
		};
		const hold = new CoarseHold(map as unknown as maplibregl.Map);
		const held = () => Object.hasOwn(cache, '_loadTile');
		const updates = Object.getPrototypeOf(cache).update as ReturnType<typeof vi.fn>;
		return { hold, held, view, map, updates };
	};
	const at = (speedMult: number) => ({ playheadTs: 0, speedMult, skipGaps: true });
	const track = [
		{ ts: 0, lat: 47, lng: 8 },
		{ ts: 60_000, lat: 47, lng: 8.1 }
	];

	it('holds only for a followed playback from 10x, zoomed in', () => {
		const { hold, held, view } = setup();
		hold.frame(true, at(1), track);
		hold.frame(false, at(60), track);
		view.zoom = 13;
		hold.frame(true, at(60), track);
		expect(held()).toBe(false);
		view.zoom = 14;
		hold.frame(true, at(10), track);
		expect(held()).toBe(true);
		hold.frame(false, at(10), track);
		expect(held()).toBe(false);
	});

	it('asks again when the way ahead changes, not every frame', () => {
		const { hold, updates } = setup();
		hold.frame(true, at(60), track);
		hold.frame(true, at(60), track);
		expect(updates).toHaveBeenCalledOnce();
	});

	it('releases at a stop, and asks for nothing on a removed map', () => {
		const { hold, held, updates, map } = setup();
		hold.frame(true, at(60), track);
		updates.mockClear();
		hold.stop();
		expect(held()).toBe(false);
		expect(updates).toHaveBeenCalledOnce();

		hold.frame(true, at(60), track);
		updates.mockClear();
		map.style = undefined;
		hold.stop();
		expect(updates).not.toHaveBeenCalled();
	});

	it('holds nothing, and does not throw, where MapLibre keeps its caches elsewhere', () => {
		for (const style of [undefined, {}]) {
			const { hold, held, map } = setup();
			map.style = style;
			for (let i = 0; i < 3; i++) hold.frame(true, at(60), track);
			expect(held()).toBe(false);
			hold.stop();
		}
	});

	it('leaves our own tiles alone', () => {
		const { hold, held } = setup(`${location.origin}/api/tiles/{z}/{x}/{y}`);
		hold.frame(true, at(60), track);
		expect(held()).toBe(false);
	});
});
