/**
 * One drawing order for the points of all tiles. Each tile is a sublayer drawn
 * after the other, so along a border one tile's whole pile lay over its
 * neighbour's: a straight edge. Depth from the point's own colour, brighter in
 * front, makes the picture independent of the order of drawing; two points of
 * one colour look the same either way.
 */
import { LayerExtension } from '@deck.gl/core';
import { ScatterplotLayer } from '@deck.gl/layers';

/** Luma: speed colours of different hue get different depths. */
const WEIGHTS = [0.2126, 0.7152, 0.0722] as const;
/** Of the depth range, at its very front: all the base map has drawn lies behind. */
const SPAN = 0.01;

/**
 * The window depth of a point's opaque pixels, nearer the brighter. What is not
 * opaque (a disc's smooth edge, a fading tile) takes the same order one span
 * behind, so it never cuts a hole into a point drawn after it.
 */
export function pointDepth([r, g, b]: readonly number[], opaque = true): number {
	const luma = (WEIGHTS[0] * r + WEIGHTS[1] * g + WEIGHTS[2] * b) / 255;
	return SPAN * ((opaque ? 0 : 1) + 1 - luma);
}

// Alpha times 1.25 makes the cloud's 204 opaque: with depth, a see-through disc
// would hide what is behind it. Hidden pixels write no depth at all.
const SHADER = `
if (color.a == 0.0) discard;
color.a = min(1.0, color.a * 1.25);
gl_FragDepth = ${SPAN} * ((color.a < 0.99 ? 1.0 : 0.0) + 1.0 - dot(color.rgb, vec3(${WEIGHTS.join(', ')})));`;

/** Needs the depth test: the layer's config says `depthTest: true`. */
export class PointOrderExtension extends LayerExtension {
	static override extensionName = 'PointOrderExtension';

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	override getShaders(this: any): any {
		// A tile's lines and areas get the extension too; only the points overlap.
		if (!(this instanceof ScatterplotLayer)) return null;
		return { inject: { 'fs:DECKGL_FILTER_COLOR': SHADER } };
	}
}
