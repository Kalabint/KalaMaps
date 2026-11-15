/**
 * Per-tile fade-in for MVTLayer that also works over data already on screen.
 *  - TileFadeExtension: fragment alpha = (now - tileFadeStart) / ms, one uniform per sublayer draw.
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

export const FADE = { ms: 400 };
/** Keep requesting frames this long after alpha hits 1, so the underlay's removal is drawn. */
const TAIL_MS = 50;

const tileFadeModule = {
	name: 'tileFade',
	fs: `layout(std140) uniform tileFadeUniforms { float alpha; } tileFade;`,
	uniformTypes: { alpha: 'f32' }
};

export class TileFadeExtension extends LayerExtension {
	static override extensionName = 'TileFadeExtension';
	static override defaultProps = { tileFadeStart: { type: 'number', value: 0 } };

	override getShaders(): any {
		return {
			modules: [tileFadeModule],
			inject: { 'fs:DECKGL_FILTER_COLOR': 'color.a *= tileFade.alpha;' }
		};
	}
	// tileFadeStart is a GeoJsonLayer prop (set in renderSubLayers); the base class forwards it to the points.
	override draw(this: any): void {
		const start: number = this.props.tileFadeStart;
		const age = performance.now() - start;
		if (start > 0 && age < FADE.ms + TAIL_MS) this.setNeedsRedraw();
		const alpha = start > 0 ? Math.min(1, Math.max(0, age / FADE.ms)) : 1;
		this.setShaderModuleProps({ tileFade: { alpha } });
	}
}

/** onTileLoad runs before TileLayer nulls tile.layers, so the previous sublayers are still there. */
export function fadeOnTileLoad(tile: any): void {
	const now = performance.now();
	const until = now + FADE.ms - 1;
	tile.gen = (tile.gen ?? 0) + 1;
	tile.fadeStart = now;
	if (tile.layers) {
		// reload: old content stays underneath
		tile.under = tile.layers;
		tile.underUntil = until;
	}
	const hold = (t: any) => {
		// zoom: placeholders stay
		if (t.isVisible) t.heldUntil = Math.max(t.heldUntil ?? 0, until);
	};
	for (let t = tile.parent; t; t = t.parent) hold(t);
	const down = (t: any) =>
		t.children.forEach((c: any) => {
			hold(c);
			down(c);
		});
	down(tile);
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
			tileFadeStart: tile.fadeStart
		});
	}
	override renderLayers(): any {
		const layers = super.renderLayers();
		const self = this as any;
		if (!self.state?.tileset) return layers;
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
