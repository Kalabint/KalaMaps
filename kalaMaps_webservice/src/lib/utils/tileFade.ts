/**
 * Per-tile fade for MVTLayer that also works over data already on screen: new content fades
 * in over what it replaces, and once it is opaque what it replaces fades out. One after the
 * other, so a point in both is covered throughout and a point only in the old content does
 * not vanish in one frame.
 *  - TileFadeExtension: fragment alpha = (now - the frame after the load's first draw) / ms,
 *    times (gone - now) / ms for content that is leaving; one uniform per sublayer draw.
 *  - fadeOnTileLoad (MVTLayer onTileLoad): stamps every load, keeps what the tile replaces drawn
 *    underneath until the newest content is opaque, then for its fade-out:
 *      zoom   -> visible placeholder tiles (ancestors / descendants) get heldUntil
 *      reload -> the previous sublayers join tile.under, each entry with its own end (fade.gone)
 *  - fadeNewTile: the fade-in alone, for the Traffic map's cell tiles (DeckGLOverlay).
 *  - FadeMVTLayer: draws the held placeholders and the under sublayers (filterSubLayer / renderLayers).
 *    Points with one order by depth (pointOrder.ts) are drawn with what is opaque first.
 *    With `wholeView` it starts the fades of a later query together, once its view is in, as the
 *    fog's heatmap does (sourceSwap.ts); the first one comes tile by tile.
 *
 * deck.gl's tile and layer internals are not typed for these ad-hoc fields, so they are `any` here.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { LayerExtension } from '@deck.gl/core';
import { MVTLayer } from '@deck.gl/geo-layers';
import { FADE, VIEW_CAP_MS, fadeAlpha, stackedAlpha } from '$lib/utils/fade';
import { PointOrderExtension } from '$lib/utils/pointOrder';
import { fogDraws, fogToShow, tileUrl } from '$lib/utils/trackTiles';
/** Keep requesting frames this long after alpha hits 1, so the underlay's removal is drawn. */
const TAIL_MS = 50;

const tileFadeModule = {
	name: 'tileFade',
	fs: `layout(std140) uniform tileFadeUniforms { float alpha; } tileFade;`,
	uniformTypes: { alpha: 'f32' }
};

export class TileFadeExtension extends LayerExtension {
	static override extensionName = 'TileFadeExtension';
	static override defaultProps = { tileFade: { type: 'object', value: null, compare: false } };

	override getShaders(): any {
		return {
			modules: [tileFadeModule],
			// A pixel faded to nothing must not hide what is behind it by its depth.
			inject: {
				'fs:DECKGL_FILTER_COLOR': 'color.a *= tileFade.alpha; if (color.a == 0.0) discard;'
			}
		};
	}
	// tileFade is a GeoJsonLayer prop (set in renderSubLayers); the base class forwards it to the points.
	// The fade starts after the load's first draw, not at the load: tiles can arrive well before the first
	// frame that shows them (style still loading), and that first frame is the long one (buffer upload),
	// so the fade starts on the frame after it. Until then the tile draws at alpha 0.
	override draw(this: any): void {
		const fade: Fade | null = this.props.tileFade;
		// Waiting for the rest of its view: nothing to redraw until that is in.
		if (fade && !fade.start && fade.wait?.()) {
			this.setShaderModuleProps({ tileFade: { alpha: 0 } });
			return;
		}
		let alpha = 1;
		if (fade) fade.begin();
		// This runs before every draw: once the fade is over and nothing is leaving,
		// alpha stays 1 without reading the clock, which is slow on some machines.
		if (fade && (!fade.settled || fade.gone)) {
			const now = performance.now();
			const age = fade.start ? now - fade.start : 0;
			let moving = !fade.start || age < FADE.ms + TAIL_MS;
			alpha = stackedAlpha(fadeAlpha(age));
			fade.settled = !moving;
			if (fade.gone) {
				// Leaving: full until FADE.ms before `gone`, then down to 0 at it.
				alpha *= stackedAlpha(fadeAlpha(fade.gone - now));
				moving ||= now > fade.gone - FADE.ms - TAIL_MS && now < fade.gone + TAIL_MS;
			}
			if (moving) this.setNeedsRedraw();
		}
		this.setShaderModuleProps({ tileFade: { alpha } });
	}
}

/** One load's fade: start is 0 until the frame after the first draw. */
export interface Fade {
	start: number;
	/** When content that is leaving is gone: it fades out over the FADE.ms before. 0 = it stays. */
	gone: number;
	/** A draw has found the fade-in over, its tail included. */
	settled: boolean;
	queued: boolean;
	/** While this says so, the clock does not start. */
	wait?: () => boolean;
	begin: () => void;
	/** Runs the fade again from alpha 0, on the same object the tile's sublayers already hold. */
	restart: (onStart?: (start: number) => void) => void;
}

/**
 * A fade for a layer with TileFadeExtension (its `tileFade` prop): its clock starts
 * on the frame after its first draw, when onStart gets the start time.
 */
export function newFade(onStart?: (start: number) => void): Fade {
	let started = onStart;
	const fade: Fade = {
		start: 0,
		gone: 0,
		settled: false,
		queued: false,
		begin() {
			if (fade.queued || fade.wait?.()) return;
			fade.queued = true;
			requestAnimationFrame(() => {
				fade.start = performance.now();
				started?.(fade.start);
			});
		},
		restart(next) {
			fade.start = 0;
			fade.gone = 0;
			fade.settled = false;
			fade.queued = false;
			started = next;
		}
	};
	return fade;
}

/** Deadline for what a load holds before its first draw, in case it never draws. */
const HOLD_CAP_MS = 5000;

/** The longest points that are in wait for the fog's picture: they are never held for good. */
const FOG_CAP_MS = 3000;

/** One query's view, shown together: `open` once all its tiles are in. */
export interface View {
	open: boolean;
	until: number;
	/** Once all tiles are in: how much longer the fog is waited for. 0 = not yet. */
	fogUntil?: number;
	/** What waits for the view besides the fades: the tiles that have nothing to draw. */
	release: (() => void)[];
}

const waiting = (view: View | undefined): boolean =>
	!!view && !view.open && performance.now() < view.until;

/** Replaced contents a tile holds; older ones fade out on their own, so fast loads pile up no buffers. */
const MAX_UNDER = 3;

/** Replaced sublayers, and the fade they draw with. */
interface Under {
	layers: any[];
	fade: Fade;
}

/** Whether a fade's content is on its way in or out at this moment, so not opaque. */
const changing = (fade: Fade | undefined, gone: number, now: number): boolean =>
	!!fade && (!fade.start || now - fade.start < FADE.ms || (gone > 0 && now >= gone - FADE.ms));

/** Sets when a fade's content is gone, keeping an earlier end. */
function leave(fade: Fade, until: number): void {
	fade.gone = fade.gone ? Math.min(fade.gone, until) : until;
}

/** Keeps content until `until`; content on its way out turns round from the alpha it has. */
function keep(fade: Fade, now: number, until: number): void {
	if (fade.gone && fade.gone - now < FADE.ms) {
		const alpha = fadeAlpha(now - fade.start) * fadeAlpha(fade.gone - now);
		fade.start = now - alpha * FADE.ms;
		fade.settled = false;
	}
	fade.gone = until;
}

/** Whether a loaded tile holds nothing to draw (no answer, no features), so no draw will start its fade. */
function isEmpty(content: any): boolean {
	if (!content) return true;
	if (Array.isArray(content)) return content.length === 0;
	const size = (g: any): number => g?.positions?.value?.length ?? 0;
	if ('points' in content || 'lines' in content || 'polygons' in content) {
		return size(content.points) + size(content.lines) + size(content.polygons) === 0;
	}
	return false;
}

/** onTileLoad runs before TileLayer nulls tile.layers, so the previous sublayers are still there. */
export function fadeOnTileLoad(tile: any): void {
	const now = performance.now();
	const view: View | undefined = waiting(tile.view) ? tile.view : undefined;
	// A waiting tile's fade starts at view.until at the latest.
	const cap = (view ? view.until : now) + HOLD_CAP_MS;
	const empty = isEmpty(tile.content);
	tile.gen = (tile.gen ?? 0) + 1;
	// reload: replaced content stays underneath, oldest first
	const under: Under[] = (tile.under ?? []).filter((u: Under) => u.fade.gone > now);
	// The fade the previous sublayers draw with. Without a start they show nothing yet.
	const old: Fade | undefined = tile.fade;
	if (tile.layers && old?.start) {
		old.gone = 0;
		under.push({ layers: tile.layers, fade: old });
	}
	under.forEach((u, i) => {
		// Nothing to wait for, or one too many: it goes from now.
		if ((empty && !view) || i < under.length - MAX_UNDER) leave(u.fade, now + FADE.ms);
		else keep(u.fade, now, cap);
	});
	tile.under = under.length ? under : null;

	// zoom: placeholders stay, those of a load this one supersedes included
	const held = new Set<any>(tile.held?.filter((t: any) => t.heldUntil - FADE.ms > now));
	const hold = (t: any) => {
		if (t.isVisible) held.add(t);
	};
	for (let t = tile.parent; t; t = t.parent) hold(t);
	const down = (t: any) =>
		t.children.forEach((c: any) => {
			hold(c);
			down(c);
		});
	down(tile);
	for (const t of held) t.heldUntil = Math.max(t.heldUntil ?? 0, cap);
	tile.held = [...held];

	// The new content is opaque FADE.ms after `start`; what it replaces then fades out.
	const release = (start: number) => {
		const until = start + 2 * FADE.ms;
		for (const u of tile.under ?? []) leave(u.fade, until);
		for (const t of held) t.heldUntil = until;
	};
	const fade: Fade = newFade((start) => {
		// A superseded load releases nothing.
		if (tile.fade !== fade) return;
		release(start);
		tile.onFadeStart?.();
	});
	tile.fade = fade;
	const fog: (() => boolean) | undefined = tile.fogWait;
	if (view || fog) fade.wait = () => waiting(view) || !!fog?.();
	// Nothing to draw, so no draw starts it: what it replaces fades out from now, or with its view.
	if (!empty) return;
	if (view) view.release.push(() => release(performance.now() - FADE.ms));
	else release(now - FADE.ms);
}

/** Whether a loaded tile above or below is drawn where `tile` lies. */
function covered(tile: any): boolean {
	for (let t = tile.parent; t; t = t.parent) if (t.isVisible) return true;
	const below = (t: any): boolean => !!t.children?.some((c: any) => c.isVisible || below(c));
	return below(tile);
}

/**
 * onTileLoad of a layer without the points' hand-over: a tile's first content fades in where
 * nothing stood in its place. What was in memory shows at once, as does what takes over from a
 * stand-in, which would leave a hole if it started from nothing, and a reload of another query.
 */
export function fadeNewTile(tile: any, inMemory: boolean): void {
	if (!tile.hadContent && !inMemory && !covered(tile)) tile.fade = newFade();
	tile.hadContent = true;
}

/** Whether a loaded tile with something in it lies over the whole of `tile`. */
function standsIn(tile: any): boolean {
	for (let t = tile?.parent; t; t = t.parent) if (t.isLoaded && t.content) return true;
	return false;
}

/** Whether `t` is an ancestor or a descendant of `tile`. */
function related(tile: any, t: any): boolean {
	for (let p = tile.parent; p; p = p.parent) if (p === t) return true;
	for (let p = t.parent; p; p = p.parent) if (p === tile) return true;
	return false;
}

/**
 * A zoom onto tiles already in the cache loads nothing, so fadeOnTileLoad never runs:
 * the cached level would replace the shown one at full alpha in one frame. Each
 * renderLayers compares every tile's visibility with the last one; a cached tile that
 * comes into view over a related tile (ancestor or descendant) that leaves it fades in
 * again, and the leaving tiles stay drawn underneath until it is opaque and then fade out,
 * as on a load.
 * A tile still on its first fade is left to it; panning cached tiles into view (no
 * related tile leaves) is not a swap and does not fade.
 */
function fadeCachedSwap(tiles: readonly any[]): void {
	const arriving: any[] = [];
	const leaving: any[] = [];
	for (const t of tiles) {
		const vis = !!t.isVisible;
		if (vis !== !!t.wasVisible) (vis ? arriving : leaving).push(t);
		t.wasVisible = vis;
	}
	if (!arriving.length || !leaving.length) return;
	const now = performance.now();
	const cap = now + HOLD_CAP_MS;
	for (const tile of arriving) {
		const fade: Fade | undefined = tile.fade;
		if (!fade?.start || now - fade.start < FADE.ms) continue;
		const held = leaving.filter((t) => related(tile, t));
		if (!held.length) continue;
		for (const t of held) t.heldUntil = Math.max(t.heldUntil ?? 0, cap);
		tile.held = held;
		fade.restart((start) => {
			if (tile.fade !== fade) return;
			for (const t of held) t.heldUntil = start + 2 * FADE.ms;
			(tile as any).onFadeStart?.();
		});
	}
}

export class FadeMVTLayer extends MVTLayer<any> {
	static override layerName = 'FadeMVTLayer';
	static override defaultProps: any = {
		onTileLoad: { type: 'function', value: fadeOnTileLoad, compare: false },
		// What a tile's sublayers draw, made of its content (trackPoints.ts).
		styleTile: { type: 'function', value: null, compare: false, optional: true },
		// Before a tile that has a stand-in is asked for: false drops it, unasked (wheelLevel.ts).
		tileWait: { type: 'function', value: null, compare: false, optional: true }
	};

	override getTileData(tile: any): any {
		const wait = (this.props as any).tileWait;
		const header = () => (this as any).state.tileset.tiles.find((t: any) => t.id === tile.id);
		if (!wait || !standsIn(header())) return super.getTileData(tile);
		return wait(tile.signal).then((wanted: boolean) => {
			if (wanted) return super.getTileData(tile);
			// Aborted, deck.gl asks again when the view comes back to it.
			header()?.abort();
			return null;
		});
	}

	// A new query: another period or device set. The first one has no picture to keep.
	override updateState(params: any): void {
		const self = this as any;
		if (params.changeFlags.dataChanged) {
			const before = self.state.query;
			self.state.query = self.props.data;
			self.state.view =
				self.props.wholeView && before
					? { open: false, until: performance.now() + VIEW_CAP_MS, release: [] }
					: undefined;
			// Nothing else may draw when the cap is up. A timer can fire a little early.
			if (self.state.view) setTimeout(() => this.askAgain(), VIEW_CAP_MS + 20);
		}
		super.updateState(params);
	}
	/** Asks for another round; the layer may be gone by then. */
	askAgain(): void {
		if ((this as any).internalState) this.setNeedsUpdate();
	}
	override finalizeState(): void {
		const self = this as any;
		if (self.state.loading) self.props.onLoading?.(false);
		super.finalizeState();
	}
	_onTileLoad(tile: any): void {
		tile.view = (this as any).state.view;
		tile.fogWait = this.fogWait(tile);
		// The order of drawing changes where the new content is opaque and the old starts to leave.
		// A little after it, as a timer can fire early.
		tile.onFadeStart = () => setTimeout(() => this.askAgain(), FADE.ms + 10);
		(MVTLayer.prototype as any)._onTileLoad.call(this, tile);
	}

	/** On a first view: true while the fog has yet to draw this tile. */
	fogWait(tile: any): (() => boolean) | undefined {
		const { data } = this.props as any;
		const { x, y, z } = tile.index;
		const drawn = data && fogDraws(data, tileUrl(data, z, x, y));
		if (!drawn) return undefined;
		let waits = true;
		const end = () => {
			if (!waits) return;
			waits = false;
			if ((this as any).internalState) this.setNeedsRedraw();
		};
		void drawn.then(end);
		setTimeout(end, FOG_CAP_MS);
		return () => waits;
	}

	// A new sublayer id per load: the old sublayer keeps its id (and GPU buffers) while it sits underneath.
	override renderSubLayers(props: any): any {
		const { tile } = props;
		return super.renderSubLayers({
			...props,
			data: (this.props as any).styleTile?.(props.data) ?? props.data,
			id: `${props.id}-g${tile.gen}`,
			tileFade: tile.fade
		});
	}
	/** Shows the view, after the fog has shown its own picture of it. */
	openView(view: View, now: number): void {
		const update = () => this.askAgain();
		// At the view's cap the fog goes over to tile by tile too: nothing to wait for.
		const fog = now < view.until ? fogToShow((this.props as any).data) : undefined;
		if (fog && !view.fogUntil) {
			view.fogUntil = now + FOG_CAP_MS;
			void fog.then(update);
			setTimeout(update, FOG_CAP_MS);
		}
		if (fog && now < view.fogUntil!) return;
		this.dropOld(now);
		view.open = true;
		for (const release of view.release.splice(0)) release();
		this.setNeedsRedraw();
	}
	/** Fades out what tiles still hold of the query before: at the cap the old picture goes. */
	dropOld(now: number): void {
		for (const tile of (this as any).state.tileset.tiles) {
			if (tile.isLoaded || !tile.layers || !tile.fade?.start) continue;
			leave(tile.fade, now + FADE.ms);
			(tile.under ??= []).push({ layers: tile.layers, fade: tile.fade });
			tile.layers = tile.content = tile.fade = null;
		}
	}
	/** Says when tiles of the view are waited for, for the map's loading indicator. */
	tellLoading(): void {
		const self = this as any;
		const { data, visible, onLoading } = self.props;
		const { view, tileset } = self.state;
		const loading = !!data && visible !== false && (!tileset.isLoaded || view?.open === false);
		if (loading === !!self.state.loading) return;
		self.state.loading = loading;
		onLoading?.(loading);
	}
	override renderLayers(): any {
		const self = this as any;
		const now = performance.now();
		const view: View | undefined = self.state?.view;
		// Before the sublayers are collected: opening may move old ones underneath.
		if (view && !view.open && (self.state.tileset?.isLoaded || now >= view.until))
			this.openView(view, now);
		const layers = super.renderLayers();
		if (!self.state?.tileset) return layers;
		this.tellLoading();
		fadeCachedSwap(self.state.tileset.tiles);
		const under: Under[] = [];
		const { opacity, pickable, extensions } = self.props;
		for (const tile of self.state.tileset.tiles) {
			if (!tile.under) continue;
			const left: Under[] = tile.under.filter((u: Under) => now < u.fade.gone);
			tile.under = left.length ? left : null;
			for (const u of left) {
				// Old instances: without the layer's current opacity they would stay full
				// while it fades out.
				const shown = u.layers[0]?.props;
				if (shown && (shown.opacity !== opacity || shown.pickable !== pickable)) {
					u.layers = u.layers.map((l) => l.clone({ opacity, pickable }));
				}
				under.push(u);
			}
		}
		if (under.length && !self.state.fadeTimer) {
			// an update after the fade to release the old sublayers; armed again while some remain
			self.state.fadeTimer = setTimeout(() => {
				self.state.fadeTimer = null;
				self.setNeedsUpdate();
			}, FADE.ms + TAIL_MS);
		}
		const beneath = under.map((u) => u.layers);
		if (!extensions?.some((e: unknown) => e instanceof PointOrderExtension))
			return [beneath, layers];
		// A point on its way in or out writes its depth like any other, and would keep out an opaque
		// one behind it that is drawn later.
		const first: any[] = [];
		const last: any[] = [];
		const put = (group: any, fade: Fade | undefined, gone: number) =>
			(changing(fade, gone, now) ? last : first).push(group);
		for (const u of under) put(u.layers, u.fade, u.fade.gone);
		// super.renderLayers gives one entry per tile, in the tiles' order.
		self.state.tileset.tiles.forEach((t: any, i: number) =>
			put((layers as any[] | null)?.[i], t.fade, t.isVisible ? 0 : (t.heldUntil ?? 0))
		);
		return [first, last];
	}
	override filterSubLayer(params: any): boolean {
		const { tile, tileFade } = params.layer.props;
		// Run before each draw of every sublayer: the clock is read only for content
		// that is underneath or held.
		// Content the tile has replaced, known by its fade not being the tile's own
		// (deck draws clones, so the instances in tile.under are not the ones asked about).
		if (tileFade && tileFade !== tile.fade) {
			return performance.now() < tileFade.gone && super.filterSubLayer(params);
		}
		// A tile drawn only because it is held fades out towards heldUntil; one shown
		// in its own right does not.
		const shown = super.filterSubLayer(params);
		if (tileFade) tileFade.gone = shown ? 0 : (tile.heldUntil ?? 0);
		// A hold found to be over is noted: a cached tile out of view is asked about on
		// every draw from then on. A new hold has another heldUntil.
		if (shown || !tile.heldUntil || tile.heldUntil === tile.holdOver) return shown;
		const held = performance.now() < tile.heldUntil;
		if (!held) tile.holdOver = tile.heldUntil;
		return held;
	}
}
