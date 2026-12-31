/**
 * One drawing order for the points of all tiles. Each tile is a sublayer drawn
 * after the other, so along a border one tile's whole pile lay over its
 * neighbour's: a straight edge. A depth of each point's own makes the picture
 * independent of the order of drawing. It comes from the point's time, scattered:
 * anything tied to the speed, the colour included, puts some speeds in front and
 * the zoomed-out map then reads as those.
 */
import { LayerExtension } from '@deck.gl/core';
import { ScatterplotLayer } from '@deck.gl/layers';

/** Of the depth range, at its very front: all the base map has drawn lies behind. */
const SPAN = 0.01;
const GOLDEN = 0.6180339887498949;

/**
 * A point's place in the order, 0 (front) to 1: the same in every tile and at every
 * zoom, evenly spread, and far apart for fixes a second from each other.
 */
export function pointOrder(f: { properties?: { timestamp?: number } }): number {
	return ((f?.properties?.timestamp ?? 0) * GOLDEN) % 1;
}

/**
 * The window depth of a point's pixels. What is not opaque (a disc's smooth edge, the
 * whole layer while it fades) takes the same order one span behind, so it never cuts a
 * hole into a point drawn after it. A tile's fade (tileFade.ts) comes after and leaves
 * the depth alone, or a point would change its place when its fade ends.
 */
export function pointDepth(order: number, opaque = true): number {
	return SPAN * ((opaque ? 0 : 1) + order);
}

// Alpha times 1.25 makes the cloud's 204 opaque: with depth, a see-through disc
// would hide what is behind it. Hidden pixels write no depth at all.
const SHADER = `
if (color.a == 0.0) discard;
color.a = min(1.0, color.a * 1.25);
gl_FragDepth = ${SPAN} * ((color.a < 0.99 ? 1.0 : 0.0) + kmPointOrder);`;

/** Needs the depth test: the layer's config says `depthTest: true`. */
export class PointOrderExtension extends LayerExtension {
	static override extensionName = 'PointOrderExtension';
	// Handed down to the point sublayers, as every accessor of an extension is.
	static override defaultProps = { getPointOrder: { type: 'accessor', value: pointOrder } };

	// A tile's lines and areas get the extension too; only the points overlap.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	override initializeState(this: any): void {
		if (!(this instanceof ScatterplotLayer)) return;
		this.getAttributeManager()?.addInstanced({
			instancePointOrder: { size: 1, accessor: 'getPointOrder' }
		});
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	override getShaders(this: any): any {
		if (!(this instanceof ScatterplotLayer)) return null;
		return {
			inject: {
				'vs:#decl': 'in float instancePointOrder; out float kmPointOrder;',
				'vs:#main-end': 'kmPointOrder = instancePointOrder;',
				'fs:#decl': 'in float kmPointOrder;',
				'fs:DECKGL_FILTER_COLOR': SHADER
			}
		};
	}
}
