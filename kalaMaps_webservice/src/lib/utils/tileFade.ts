/**
 * Per-tile fade-in for MVTLayer that also works over data already on screen.
 *  - TileFadeExtension: fragment alpha = (now - the frame after the load's first draw) / ms, one uniform per sublayer draw.
 *  - fadeOnTileLoad (MVTLayer onTileLoad): stamps every load, keeps what the tile replaces drawn
 *    underneath until the new content is opaque:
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
		if (fade) {
			fade.begin();
			const age = fade.start ? performance.now() - fade.start : 0;
			if (!fade.start || age < FADE.ms + TAIL_MS) this.setNeedsRedraw();
			alpha = fadeAlpha(age);
		}
		this.setShaderModuleProps({ tileFade: { alpha } });
	}
}

/** One load's fade: start is 0 until the frame after the first draw. */
export interface Fade {
	start: number;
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
			fade.queued = false;
			started = next;
		}
	};
	return fade;
}

/** Deadline for what a load holds before its first draw, in case it never draws. */
const HOLD_CAP_MS = 5000;

/** onTileLoad runs before TileLayer nulls tile.layers, so the previous sublayers are still there. */
export function fadeOnTileLoad(tile: any): void {
	const now = performance.now();
	const cap = now + HOLD_CAP_MS;
	tile.gen = (tile.gen ?? 0) + 1;
	if (tile.layers) {
		// reload: old content stays underneath
		tile.under = tile.layers;
		tile.underUntil = cap;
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
	const fade = newFade((start) => {
		const until = start + FADE.ms - 1;
		if (tile.under) tile.underUntil = until;
		for (const t of held) t.heldUntil = until;
	});
	tile.fade = fade;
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
 * again, and the leaving tiles stay drawn underneath until it is opaque, as on a load.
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
			for (const t of held) t.heldUntil = start + FADE.ms - 1;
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
			// one update after the fade to release the old sublayers
			self.state.fadeTimer = setTimeout(() => {
				self.state.fadeTimer = null;
				self.setNeedsUpdate();
			}, FADE.ms + TAIL_MS);
		}
		return [under, layers];
	}
	override filterSubLayer(params: any): boolean {
		const tile = params.layer.props.tile;
		const now = performance.now();
		if (tile.under?.includes(params.layer)) {
			return now < tile.underUntil && super.filterSubLayer(params);
		}
		return super.filterSubLayer(params) || now < (tile.heldUntil ?? 0);
	}
}
