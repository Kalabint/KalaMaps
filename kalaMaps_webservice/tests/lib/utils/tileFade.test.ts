import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MVTLayer } from '@deck.gl/geo-layers';
import {
	FadeMVTLayer,
	TileFadeExtension,
	fadeNewTile,
	fadeOnTileLoad,
	newFade,
	type Fade,
	type View
} from '$lib/utils/tileFade';
import { PointOrderExtension } from '$lib/utils/pointOrder';
import { fogComing, fogFills } from '$lib/utils/trackTiles';
import { FADE, VIEW_CAP_MS, stackedAlpha } from '$lib/utils/fade';

let now = 0;
let frames: (() => void)[] = [];
let reads: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	now = 1000;
	frames = [];
	reads = vi.spyOn(performance, 'now').mockImplementation(() => now);
	vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** The next animation frame, which starts the fades that drew. */
const nextFrame = () => frames.splice(0).forEach((f) => f());

/** One draw of a sublayer with this fade: the alpha set, and whether it asked for a frame. */
function draw(fade: Fade | null): { alpha: number; redraw: boolean } {
	let alpha = NaN;
	let redraw = false;
	TileFadeExtension.prototype.draw.call(
		{
			props: { tileFade: fade },
			setNeedsRedraw: () => (redraw = true),
			setShaderModuleProps: (p: { tileFade: { alpha: number } }) => (alpha = p.tileFade.alpha)
		} as never
	);
	return { alpha, redraw };
}

/** A fade drawn once, started, and drawn again after its end and its tail. */
function settled(): Fade {
	const fade = newFade();
	draw(fade);
	nextFrame();
	now += FADE.ms + 100;
	draw(fade);
	return fade;
}

describe('TileFadeExtension.draw', () => {
	it('fades in from the frame after the first draw, and asks for frames through the tail', () => {
		const fade = newFade();
		expect(draw(fade)).toEqual({ alpha: 0, redraw: true });
		nextFrame();
		now += FADE.ms / 4;
		expect(draw(fade)).toEqual({ alpha: stackedAlpha(0.25), redraw: true });
		now += 0.75 * FADE.ms + 10; // over, inside the tail
		expect(draw(fade)).toEqual({ alpha: 1, redraw: true });
		now += FADE.ms;
		expect(draw(fade)).toEqual({ alpha: 1, redraw: false });
	});

	it('reads no clock once the fade is over', () => {
		const fade = settled();
		reads.mockClear();
		expect(draw(fade)).toEqual({ alpha: 1, redraw: false });
		expect(draw(fade)).toEqual({ alpha: 1, redraw: false });
		expect(reads).not.toHaveBeenCalled();
	});

	it('fades out towards a `gone` set after settling', () => {
		const fade = settled();
		fade.gone = now + 2 * FADE.ms;
		expect(draw(fade)).toEqual({ alpha: 1, redraw: false });
		now += 1.5 * FADE.ms;
		expect(draw(fade)).toEqual({ alpha: stackedAlpha(0.5), redraw: true });
		now += FADE.ms;
		expect(draw(fade)).toEqual({ alpha: 0, redraw: false });
		// Shown again in its own right.
		fade.gone = 0;
		expect(draw(fade)).toEqual({ alpha: 1, redraw: false });
	});

	it('runs the fade again on a restart after settling', () => {
		const fade = settled();
		fade.restart();
		expect(draw(fade)).toEqual({ alpha: 0, redraw: true });
		nextFrame();
		now += FADE.ms / 2;
		expect(draw(fade)).toEqual({ alpha: stackedAlpha(0.5), redraw: true });
	});

	it('draws a layer without a fade in full, without the clock', () => {
		reads.mockClear();
		expect(draw(null)).toEqual({ alpha: 1, redraw: false });
		expect(reads).not.toHaveBeenCalled();
	});
});

describe('FadeMVTLayer.filterSubLayer', () => {
	let visible: boolean;
	beforeEach(() => {
		visible = true;
		vi.spyOn(MVTLayer.prototype, 'filterSubLayer').mockImplementation(() => visible);
	});

	/** Whether the sublayer drawing with `tileFade` on this tile is drawn. */
	const drawn = (tile: object, tileFade: Fade) =>
		FadeMVTLayer.prototype.filterSubLayer.call(
			{} as never,
			{ layer: { props: { tile, tileFade } } } as never
		);

	it('reads no clock for a settled tile, in view or not', () => {
		const fade = settled();
		const tile = { fade };
		reads.mockClear();
		expect(drawn(tile, fade)).toBe(true);
		visible = false;
		expect(drawn(tile, fade)).toBe(false);
		expect(reads).not.toHaveBeenCalled();
	});

	it('draws a held tile until heldUntil, fading towards it, then reads no clock', () => {
		const fade = settled();
		const until = now + 2 * FADE.ms;
		const tile = { fade, heldUntil: until };
		visible = false;
		expect(drawn(tile, fade)).toBe(true);
		expect(fade.gone).toBe(until);
		now = until;
		expect(drawn(tile, fade)).toBe(false);
		reads.mockClear();
		expect(drawn(tile, fade)).toBe(false);
		expect(reads).not.toHaveBeenCalled();
		// Held again: asked about the clock again.
		tile.heldUntil = now + FADE.ms;
		expect(drawn(tile, fade)).toBe(true);
	});

	it('does not fade out a held tile that is shown in its own right', () => {
		const fade = settled();
		const tile = { fade, heldUntil: now + 2 * FADE.ms };
		reads.mockClear();
		expect(drawn(tile, fade)).toBe(true);
		expect(fade.gone).toBe(0);
		expect(reads).not.toHaveBeenCalled();
	});

	it('draws content underneath until it is gone, only where the tile is in view', () => {
		const old = settled();
		old.gone = now + FADE.ms;
		const tile = { fade: newFade() };
		expect(drawn(tile, old)).toBe(true);
		visible = false;
		expect(drawn(tile, old)).toBe(false);
		visible = true;
		now += FADE.ms;
		expect(drawn(tile, old)).toBe(false);
		// The tile's own content is not content underneath.
		expect(drawn(tile, tile.fade)).toBe(true);
	});
});

interface Sub {
	name: string;
	props: { tile: Tile; tileFade: Fade; opacity: number; pickable: boolean };
	clone: (p: object) => Sub;
}
interface Tile {
	parent: Tile | null;
	children: Tile[];
	content: unknown;
	isVisible: boolean;
	heldUntil?: number;
	fade?: Fade;
	layers?: Sub[] | null;
	under?: unknown;
}

const FULL = { points: { positions: { value: [1, 2] } } };
const EMPTY = { points: { positions: { value: [] } } };
/** A frame of the stepped clock. */
const FRAME = 1000 / 60;

/** Loads on one tile as deck runs them, and what is drawn of them. */
describe('FadeMVTLayer loads over loads', () => {
	let layer: { opacity: number; pickable: boolean };
	beforeEach(() => {
		layer = { opacity: 1, pickable: true };
		vi.spyOn(MVTLayer.prototype, 'filterSubLayer').mockImplementation(
			(p: unknown) => (p as { layer: Sub }).layer.props.tile.isVisible
		);
		vi.spyOn(MVTLayer.prototype, 'renderLayers').mockImplementation(() => []);
	});

	const newTile = (parent: Tile | null = null): Tile => {
		const t: Tile = { parent, children: [], content: FULL, isVisible: true };
		parent?.children.push(t);
		return t;
	};
	const sub = (name: string, props: Sub['props']): Sub => ({
		name,
		props,
		clone: (p) => sub(name, { ...props, ...p })
	});
	/** The load's onTileLoad, then the sublayers deck renders for it. */
	const load = (tile: Tile, name: string, content: unknown = FULL) => {
		tile.content = content;
		fadeOnTileLoad(tile);
		tile.layers = [sub(name, { tile, tileFade: tile.fade!, ...layer })];
	};
	const underneath = (tile: Tile): Sub[] => {
		const self = {
			props: layer,
			state: { tileset: { tiles: [tile] }, fadeTimer: 1 },
			setNeedsUpdate: () => {},
			tellLoading: () => {}
		};
		const [under] = FadeMVTLayer.prototype.renderLayers.call(self as never) as unknown[][];
		return under.flat(2) as Sub[];
	};
	/** `ms` later one frame is drawn: each drawn content's alpha, by name. */
	const frame = (tile: Tile, ms = 0): Record<string, number> => {
		now += ms;
		const out: Record<string, number> = {};
		for (const l of [...underneath(tile), ...(tile.layers ?? [])]) {
			const self = {} as never;
			if (!FadeMVTLayer.prototype.filterSubLayer.call(self, { layer: l } as never)) continue;
			out[l.name] = Math.round(draw(l.props.tileFade).alpha * 1000) / 1000;
		}
		nextFrame();
		return out;
	};
	/** A tile showing `name` in full. */
	const showing = (name: string, tile = newTile()) => {
		load(tile, name);
		frame(tile);
		frame(tile, FADE.ms + 100);
		return tile;
	};
	const ramp = (a: number) => Math.round(stackedAlpha(a) * 1000) / 1000;

	it('keeps the old content under a second load two frames after the first', () => {
		const tile = showing('A');
		load(tile, 'B');
		frame(tile);
		frame(tile, 2 * FRAME);
		load(tile, 'C');
		expect(frame(tile)).toEqual({ A: 1, B: ramp((2 * FRAME) / FADE.ms), C: 0 });
	});

	it('holds all of it until the newest content is opaque; a superseded load goes on fading in', () => {
		const tile = showing('A');
		load(tile, 'B');
		frame(tile);
		frame(tile, FADE.ms / 2);
		load(tile, 'C');
		expect(frame(tile)).toEqual({ A: 1, B: ramp(0.5), C: 0 });
		expect(frame(tile, FADE.ms / 2)).toEqual({ A: 1, B: 1, C: ramp(0.5) });
		expect(frame(tile, FADE.ms / 2)).toEqual({ A: 1, B: 1, C: 1 });
		expect(frame(tile, FADE.ms / 2)).toEqual({ A: ramp(0.5), B: ramp(0.5), C: 1 });
		expect(frame(tile, FADE.ms / 2)).toEqual({ C: 1 });
		expect(tile.under).toBeNull();
	});

	it('turns content on its way out round from the alpha it has', () => {
		const tile = showing('A');
		load(tile, 'B');
		frame(tile);
		frame(tile, FADE.ms);
		expect(frame(tile, 0.75 * FADE.ms)).toEqual({ A: ramp(0.25), B: 1 });
		load(tile, 'C');
		expect(frame(tile)).toEqual({ A: ramp(0.25), B: 1, C: 0 });
		expect(frame(tile, FADE.ms / 4)).toEqual({ A: ramp(0.5), B: 1, C: ramp(0.25) });
	});

	it('does not keep a load that was never drawn', () => {
		const tile = showing('A');
		load(tile, 'B');
		load(tile, 'C');
		expect(underneath(tile).map((l) => l.name)).toEqual(['A']);
		expect(frame(tile)).toEqual({ A: 1, C: 0 });
	});

	it('lets a superseded load that starts late release nothing', () => {
		const parent = showing('P');
		const tile = newTile(parent);
		showing('A', tile);
		load(tile, 'B');
		const cap = parent.heldUntil!;
		draw(tile.fade!); // drawn, its start still queued
		load(tile, 'C');
		nextFrame();
		expect(parent.heldUntil).toBeGreaterThanOrEqual(cap);
		now += 3 * FADE.ms;
		expect(frame(tile)).toEqual({ A: 1, C: 0 });
	});

	it('takes over the placeholders a superseded load holds', () => {
		const parent = newTile();
		const tile = newTile(parent);
		load(tile, 'B');
		parent.isVisible = false; // only the hold draws it from here
		load(tile, 'C');
		// Only the newest load draws.
		draw(tile.fade!);
		nextFrame();
		expect(parent.heldUntil).toBe(now + 2 * FADE.ms);
	});

	it('bounds what it holds, and nothing leaves in one frame', () => {
		const tile = showing('A');
		let before: Record<string, number> = frame(tile);
		let most = 0;
		for (let n = 0; n < 120; n++) {
			if (n % 3 === 0 && n < 45) load(tile, `L${n}`);
			const seen = frame(tile, FRAME);
			for (const [name, a] of Object.entries(before)) {
				expect(a - (seen[name] ?? 0), `${name} at frame ${n}`).toBeLessThan(0.15);
			}
			// One load every third frame: at most eight are fading out at once.
			most = Math.max(most, underneath(tile).length);
			before = seen;
		}
		expect(most).toBeLessThanOrEqual(3 + 8);
		expect(Object.keys(before)).toEqual(['L42']);
		// Loads far apart in time are held, no more than the three.
		for (const name of ['B', 'C', 'D', 'E', 'F']) {
			load(tile, name);
			frame(tile);
			frame(tile, FRAME);
		}
		frame(tile, FADE.ms + 100);
		expect(underneath(tile).map((l) => l.name)).toEqual(['C', 'D', 'E']);
	});

	it('lets everything go at once for an empty tile', () => {
		const tile = showing('A');
		load(tile, 'B');
		frame(tile);
		frame(tile, FADE.ms / 2);
		load(tile, 'C', EMPTY);
		expect(frame(tile)).toMatchObject({ A: 1, B: ramp(0.5) });
		expect(frame(tile, FADE.ms / 2).A).toBe(ramp(0.5));
		expect(Object.keys(frame(tile, FADE.ms / 2))).toEqual(['C']);
	});

	/** The drawing order renderLayers gives these tiles, by name. */
	const drawOrder = (tiles: Tile[], extensions: unknown[] = [new PointOrderExtension()]) => {
		vi.mocked(MVTLayer.prototype.renderLayers).mockImplementation(
			() => tiles.map((t) => t.layers) as never
		);
		const self = {
			props: { ...layer, extensions },
			state: { tileset: { tiles }, fadeTimer: 1 },
			setNeedsUpdate: () => {},
			tellLoading: () => {}
		};
		const out = FadeMVTLayer.prototype.renderLayers.call(self as never) as unknown[];
		return (out.flat(3) as Sub[]).map((l) => l.name);
	};

	it('draws what is opaque first: the old content while the new fades in, then the new', () => {
		// A neighbour that stays opaque, after the loading tile in the tileset.
		const tile = showing('A');
		const neighbour = showing('N');
		load(tile, 'B');
		expect(drawOrder([tile, neighbour])).toEqual(['A', 'N', 'B']);
		frame(tile);
		frame(tile, FADE.ms / 2);
		expect(drawOrder([tile, neighbour])).toEqual(['A', 'N', 'B']);
		frame(tile, FADE.ms / 2);
		expect(drawOrder([tile, neighbour])).toEqual(['B', 'N', 'A']);
		frame(tile, FADE.ms / 2);
		expect(drawOrder([tile, neighbour])).toEqual(['B', 'N', 'A']);
	});

	it('draws a held placeholder first until it starts to leave', () => {
		const parent = showing('P');
		const tile = newTile(parent);
		load(tile, 'C');
		parent.isVisible = false;
		expect(drawOrder([parent, tile])).toEqual(['P', 'C']);
		frame(tile);
		frame(tile, FADE.ms);
		expect(drawOrder([parent, tile])).toEqual(['C', 'P']);
	});

	it('keeps the old content underneath where the points have no order', () => {
		const tile = showing('A');
		load(tile, 'B');
		frame(tile);
		frame(tile, FADE.ms);
		expect(drawOrder([tile], [])).toEqual(['A', 'B']);
	});

	it('asks for an update once the new content is opaque', () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		const askAgain = vi.fn();
		const self = Object.assign(Object.create(FadeMVTLayer.prototype), { askAgain });
		Object.defineProperties(self, {
			state: { value: {} },
			props: { value: {} }
		});
		vi.spyOn(MVTLayer.prototype as unknown as { _onTileLoad(): void }, '_onTileLoad').mockImplementation(
			() => {}
		);
		const tile = newTile() as Tile & { index: object; onFadeStart?: () => void };
		tile.index = { x: 0, y: 0, z: 0 };
		self._onTileLoad(tile);
		load(tile, 'A');
		frame(tile);
		vi.advanceTimersByTime(FADE.ms);
		expect(askAgain).not.toHaveBeenCalled();
		vi.advanceTimersByTime(10);
		expect(askAgain).toHaveBeenCalledOnce();
		vi.useRealTimers();
	});

	it('gives the content underneath the layer\'s opacity and pickability', () => {
		const tile = showing('A');
		load(tile, 'B');
		layer = { opacity: 0.25, pickable: false };
		expect(underneath(tile).map((l) => [l.name, l.props.opacity, l.props.pickable])).toEqual([
			['A', 0.25, false]
		]);
	});
});

describe('a tile of a view shown as a whole', () => {
	const view = (until = now + 30_000): View => ({ open: false, until, release: [] });

	/** A tile whose earlier content is on screen. */
	function shown(content: unknown, v?: View) {
		const old = newFade();
		old.start = 1;
		const tile = { content, view: v, fade: old, layers: ['old'], children: [], parent: null };
		// As deck.gl's untyped tile.
		return tile as typeof tile & Record<'under' | 'held', unknown>;
	}

	it('starts its fade only once the view is open', () => {
		const v = view();
		const tile = shown(FULL, v);
		fadeOnTileLoad(tile);
		expect(draw(tile.fade)).toEqual({ alpha: 0, redraw: false });
		expect(frames).toHaveLength(0);
		v.open = true;
		draw(tile.fade);
		expect(frames).toHaveLength(1);
	});

	it('keeps what an empty tile replaces until the view opens', () => {
		const v = view();
		const tile = shown(EMPTY, v);
		const old = tile.fade;
		fadeOnTileLoad(tile);
		// Kept past the view's cap, where the fades start at the latest.
		expect(old.gone).toBeGreaterThan(v.until);
		v.open = true;
		v.release.forEach((r) => r());
		expect(old.gone).toBeLessThan(v.until);
	});

	it('waits for no view that is open or has taken too long', () => {
		for (const v of [undefined, { ...view(), open: true }, view(0)]) {
			const tile = shown(EMPTY, v);
			const old = tile.fade;
			fadeOnTileLoad(tile);
			expect(tile.fade.wait).toBeUndefined();
			expect(old.gone - now).toBeLessThan(1000);
		}
	});

	it('is opened by the layer when the last tile is in', () => {
		const release = vi.fn();
		const v: View = { ...view(), release: [release] };
		const tileset = { isLoaded: false, tiles: [] };
		const layer = Object.assign(Object.create(FadeMVTLayer.prototype), { setNeedsRedraw: vi.fn() });
		Object.defineProperties(layer, {
			state: { value: { view: v, tileset } },
			props: { value: {} }
		});
		vi.spyOn(MVTLayer.prototype, 'renderLayers').mockReturnValue([] as never);
		FadeMVTLayer.prototype.renderLayers.call(layer);
		expect(v.open).toBe(false);
		tileset.isLoaded = true;
		FadeMVTLayer.prototype.renderLayers.call(layer);
		expect([v.open, release.mock.calls.length]).toEqual([true, 1]);
	});
});

describe('a view whose fog is still coming', () => {
	afterEach(() => vi.useRealTimers());

	function loaded(url: string) {
		const view: View = { open: false, until: now + 30_000, release: [] };
		const layer = { props: { data: url }, internalState: {}, setNeedsUpdate: vi.fn() };
		const self = Object.assign(Object.create(FadeMVTLayer.prototype), {
			internalState: {},
			setNeedsUpdate: layer.setNeedsUpdate,
			setNeedsRedraw: () => {}
		});
		Object.defineProperties(self, {
			state: { value: { tileset: { tiles: [] } } },
			props: { value: layer.props }
		});
		const open = () => self.openView(view, now);
		return { view, layer, open };
	}

	it('opens once the fog shows, and is drawn for it', async () => {
		const shows = fogComing('/a');
		const { view, layer, open } = loaded('/a');
		open();
		expect(view.open).toBe(false);
		shows();
		await Promise.resolve();
		expect(layer.setNeedsUpdate).toHaveBeenCalled();
		open();
		expect(view.open).toBe(true);
	});

	it('opens without it after 3 s, and at once for other tiles', () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		const shows = fogComing('/b');
		const other = loaded('/c');
		other.open();
		expect(other.view.open).toBe(true);
		const { view, layer, open } = loaded('/b');
		open();
		now += 3000;
		vi.advanceTimersByTime(3000);
		expect(layer.setNeedsUpdate).toHaveBeenCalled();
		open();
		expect(view.open).toBe(true);
		shows();
	});
});

describe('the view a new query waits for', () => {
	afterEach(() => vi.useRealTimers());

	function layer(props: Record<string, unknown>, state: Record<string, unknown> = {}) {
		const l = Object.assign(Object.create(FadeMVTLayer.prototype), {
			internalState: {},
			setNeedsUpdate: vi.fn(),
			setNeedsRedraw: vi.fn()
		});
		Object.defineProperties(l, {
			state: { value: state },
			props: { value: props, writable: true }
		});
		return l;
	}
	const query = (l: ReturnType<typeof layer>, data: string) => {
		l.props = { ...l.props, data };
		l.updateState({ changeFlags: { dataChanged: true } });
		return l.state.view as View | undefined;
	};

	it('is none for the first query, and ends after the cap for a later one', () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		vi.spyOn(MVTLayer.prototype, 'updateState').mockImplementation(() => {});
		const l = layer({ wholeView: true });
		expect(query(l, '')).toBeUndefined();
		expect(query(l, '/a')).toBeUndefined();
		expect(query(l, '/b')!.until).toBe(now + VIEW_CAP_MS);
		vi.advanceTimersByTime(VIEW_CAP_MS + 20);
		expect(l.setNeedsUpdate).toHaveBeenCalled();
	});

	it('takes the old picture out where nothing new is in at the cap', () => {
		const old = newFade();
		old.start = 1;
		const stale: Record<string, unknown> = {
			isLoaded: false,
			layers: ['old'],
			content: {},
			fade: old
		};
		const fresh = { isLoaded: true, layers: ['new'], content: {}, fade: newFade() };
		const view: View = { open: false, until: now, release: [] };
		const l = layer({ data: '/b' }, { view, tileset: { tiles: [stale, fresh] } });
		l.openView(view, now);
		expect(view.open).toBe(true);
		expect([stale.layers, stale.content]).toEqual([null, null]);
		expect(stale.under).toEqual([{ layers: ['old'], fade: old }]);
		expect(old.gone).toBe(now + FADE.ms);
		expect(fresh.layers).toEqual(['new']);
	});

	it('is told as loading while tiles of the view are waited for', () => {
		const onLoading = vi.fn();
		const view: View = { open: false, until: now, release: [] };
		const tileset = { isLoaded: false };
		const l = layer({ data: '/a', visible: true, onLoading }, { view, tileset });
		l.tellLoading();
		tileset.isLoaded = true;
		l.tellLoading();
		view.open = true;
		l.tellLoading();
		expect(onLoading.mock.calls).toEqual([[true], [false]]);
	});
});

describe('a tile of a first view the fog is filling', () => {
	afterEach(() => vi.useRealTimers());

	it('starts its fade once the fog has drawn the tile', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		const fill = fogFills('/f/{z}/{x}/{y}');
		const layer = Object.assign(Object.create(FadeMVTLayer.prototype), {
			internalState: {},
			setNeedsRedraw: vi.fn()
		});
		Object.defineProperty(layer, 'props', { value: { data: '/f/{z}/{x}/{y}' } });
		const tile = { content: FULL, children: [], parent: null, index: { x: 1, y: 2, z: 3 } } as never;
		const t = tile as { index: object; fade: Fade; fogWait?: () => boolean };
		t.fogWait = layer.fogWait(t);
		fadeOnTileLoad(t);
		expect(draw(t.fade)).toEqual({ alpha: 0, redraw: false });
		expect(frames).toHaveLength(0);
		fill.drew('/f/3/1/2');
		await Promise.resolve();
		expect(layer.setNeedsRedraw).toHaveBeenCalled();
		draw(t.fade);
		expect(frames).toHaveLength(1);
		const waits = layer.fogWait({ index: { x: 0, y: 0, z: 3 } }) as () => boolean;
		expect(waits()).toBe(true);
		vi.advanceTimersByTime(3000);
		expect(waits()).toBe(false);
		fill.end();
		expect(layer.fogWait({ index: { x: 0, y: 1, z: 3 } })).toBeUndefined();
	});
});

describe('fadeNewTile', () => {
	type T = { parent: T | null; children: T[]; isVisible: boolean; fade?: Fade };
	const tile = (parent: T | null = null, isVisible = false): T => {
		const t: T = { parent, children: [], isVisible };
		parent?.children.push(t);
		return t;
	};

	it('fades a tile that arrives where nothing was drawn', () => {
		const t = tile();
		fadeNewTile(t, false);
		expect(draw(t.fade!).alpha).toBe(0);
	});

	it('shows a tile from memory at once, also when it loads again for another query', () => {
		const t = tile();
		fadeNewTile(t, true);
		fadeNewTile(t, false);
		expect(t.fade).toBeUndefined();
	});

	it('shows at once what takes over from a tile above or below it', () => {
		const under = tile(tile(null, true));
		fadeNewTile(under, false);
		expect(under.fade).toBeUndefined();
		const over = tile();
		tile(tile(over), true);
		fadeNewTile(over, false);
		expect(over.fade).toBeUndefined();
	});
});

// deck.gl types neither a tile header nor a layer's state.
/* eslint-disable @typescript-eslint/no-explicit-any */
describe('FadeMVTLayer tile wait', () => {
	const ask = (parent: unknown, tileWait: () => Promise<boolean>) => {
		const header = { id: '1', parent, abort: vi.fn() };
		const layer = { props: { tileWait }, state: { tileset: { tiles: [header] } } };
		const get = vi
			.spyOn(MVTLayer.prototype as any, 'getTileData')
			.mockReturnValue('the tile' as never);
		const tile = { id: '1', signal: new AbortController().signal };
		const answer = (FadeMVTLayer.prototype as any).getTileData.call(layer, tile);
		return { header, get, answer };
	};
	const drawn = { isLoaded: true, content: {} };

	it('asks at once where nothing stands in', () => {
		const wait = vi.fn(async () => false);
		for (const parent of [null, { isLoaded: false, content: null }]) {
			expect(ask(parent, wait).answer).toBe('the tile');
		}
		expect(wait).not.toHaveBeenCalled();
	});

	it('asks for a covered tile once it is wanted', async () => {
		const t = ask(drawn, async () => true);
		expect(await t.answer).toBe('the tile');
		expect(t.header.abort).not.toHaveBeenCalled();
	});

	it('drops a covered tile that is not wanted, unasked', async () => {
		const t = ask(drawn, async () => false);
		expect(await t.answer).toBeNull();
		expect(t.get).not.toHaveBeenCalled();
		expect(t.header.abort).toHaveBeenCalled();
	});
});
/* eslint-enable @typescript-eslint/no-explicit-any */
