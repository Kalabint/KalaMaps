/**
 * Per-tile fade for MVTLayer that also works over data already on screen: new content fades
 * in over what it replaces, and once it is opaque what it replaces fades out. One after the
 * other, so a point in both is covered throughout and a point only in the old content does
 * not vanish in one frame.
 *  - TileFadeExtension: fragment alpha = (now - the frame after the load's first draw) / ms,
 *    times (gone - now) / ms for content that is leaving; one uniform per sublayer draw.
 *  - fadeOnTileLoad (MVTLayer onTileLoad): stamps every load, keeps what the tile replaces drawn
 *    underneath until the new content is opaque, then for its fade-out:
 *      zoom   -> visible placeholder tiles (ancestors / descendants) get heldUntil
 *      reload -> the header's previous sublayers are kept as tile.under until underUntil
 *  - FadeMVTLayer: draws the held placeholders and the under sublayers (filterSubLayer / renderLayers).
 *
 * deck.gl's tile and layer internals are not typed for these ad-hoc fields, so they are `any` here.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { LayerExtension } from '@deck.gl/core';
import { MVTLayer } from '@deck.gl/geo-layers';
import { FADE, fadeAlpha } from '$lib/utils/fade';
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
			inject: { 'fs:DECKGL_FILTER_COLOR': 'color.a *= tileFade.alpha;' }
		};
	}
	// tileFade is a GeoJsonLayer prop (set in renderSubLayers); the base class forwards it to the points.
	// The fade starts after the load's first draw, not at the load: tiles can arrive well before the first
	// frame that shows them (style still loading), and that first frame is the long one (buffer upload),
	// so the fade starts on the frame after it. Until then the tile draws at alpha 0.
	override draw(this: any): void {
		const fade: Fade | null = this.props.tileFade;
		let alpha = 1;
		if (fade) fade.begin();
		// This runs before every draw: once the fade is over and nothing is leaving,
		// alpha stays 1 without reading the clock, which is slow on some machines.
		if (fade && (!fade.settled || fade.gone)) {
			const now = performance.now();
			const age = fade.start ? now - fade.start : 0;
			let moving = !fade.start || age < FADE.ms + TAIL_MS;
			alpha = fadeAlpha(age);
			fade.settled = !moving;
			if (fade.gone) {
				// Leaving: full until FADE.ms before `gone`, then down to 0 at it.
				alpha *= fadeAlpha(fade.gone - now);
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
			if (fade.queued) return;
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
	const cap = now + HOLD_CAP_MS;
	tile.gen = (tile.gen ?? 0) + 1;
	// The fade the previous sublayers draw with: it takes their fade-out.
	const old: Fade | undefined = tile.fade;
	if (tile.layers) {
		// reload: old content stays underneath
		tile.under = tile.layers;
		tile.underUntil = cap;
		if (old) old.gone = cap;
	}
	const held: any[] = [];
	const hold = (t: any) => {
		// zoom: placeholders stay
		if (t.isVisible) {
			t.heldUntil = Math.max(t.heldUntil ?? 0, cap);
			held.push(t);
		}
	};
	for (let t = tile.parent; t; t = t.parent) hold(t);
	const down = (t: any) =>
		t.children.forEach((c: any) => {
			hold(c);
			down(c);
		});
	down(tile);
	// The new content is opaque FADE.ms after `start`; what it replaces then fades out.
	const release = (start: number) => {
		const until = start + 2 * FADE.ms;
		if (tile.under) {
			tile.underUntil = until;
			if (old) old.gone = until;
		}
		for (const t of held) t.heldUntil = until;
	};
	tile.fade = newFade(release);
	// Nothing to draw, so nothing to wait for: what it replaces fades out from now.
	if (isEmpty(tile.content)) release(now - FADE.ms);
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
		fade.restart((start) => {
			for (const t of held) t.heldUntil = start + 2 * FADE.ms;
		});
	}
}

export class FadeMVTLayer extends MVTLayer<any> {
	static override layerName = 'FadeMVTLayer';
	static override defaultProps: any = {
		onTileLoad: { type: 'function', value: fadeOnTileLoad, compare: false }
	};

	// A new sublayer id per load: the old sublayer keeps its id (and GPU buffers) while it sits underneath.
	override renderSubLayers(props: any): any {
		const { tile } = props;
		return super.renderSubLayers({
			...props,
			id: `${props.id}-g${tile.gen}`,
			tileFade: tile.fade
		});
	}
	override renderLayers(): any {
		const layers = super.renderLayers();
		const self = this as any;
		if (!self.state?.tileset) return layers;
		fadeCachedSwap(self.state.tileset.tiles);
		const now = performance.now();
		const under: any[] = [];
		for (const tile of self.state.tileset.tiles) {
			if (!tile.under) continue;
			if (now < tile.underUntil) under.push(tile.under);
			else tile.under = null;
		}
		if (under.length && !self.state.fadeTimer) {
			// an update after the fade to release the old sublayers; armed again while some remain
			self.state.fadeTimer = setTimeout(() => {
				self.state.fadeTimer = null;
				self.setNeedsUpdate();
			}, FADE.ms + TAIL_MS);
		}
		return [under, layers];
	}
	override filterSubLayer(params: any): boolean {
		const { tile, tileFade } = params.layer.props;
		// Run before each draw of every sublayer: the clock is read only for a tile
		// that has content underneath or is held.
		// Content the tile has replaced, known by its fade no longer being the tile's own
		// (deck draws clones, so the instances in tile.under are not the ones asked about).
		if (tile.under && tileFade !== tile.fade) {
			return performance.now() < tile.underUntil && super.filterSubLayer(params);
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
