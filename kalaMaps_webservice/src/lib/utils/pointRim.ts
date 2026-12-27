/**
 * A grey rim round the track cloud as a whole, in its one draw call: every point
 * writes its middle nearer than its rim, so a rim never covers another point's
 * middle and what is left of them is the outline of the lot. A second layer
 * under millions of points would cost their decoding and buffers again.
 */
import { LayerExtension } from '@deck.gl/core';
import { ScatterplotLayer } from '@deck.gl/layers';

type Rgb = [number, number, number];

/** The rim's width on screen, added to the radius so that the middle keeps its size. */
export const RIM_PX = 1;

/**
 * Two constant depths: equal ones keep the drawing order among the middles (a
 * depth read off the fragment differs by rounding and lets it flicker on a tilted
 * map), and both are in front of all the base map has drawn, its raised
 * buildings included, as the cloud is without them.
 */
const shader = ([r, g, b]: Rgb) => `
if (color.a == 0.0) discard;
bool kmRim = length(geometry.uv) * kmOuterPx > kmOuterPx - float(${RIM_PX});
if (kmRim) color.rgb = vec3(${r}.0, ${g}.0, ${b}.0) / 255.0;
// Opaque middles, so that the rim under them does not lift their speed colour.
else color.a = min(1.0, color.a * 1.25);
gl_FragDepth = kmRim ? 0.000002 : 0.000001;`;

export class PointRimExtension extends LayerExtension<{ colour: Rgb }> {
	static override extensionName = 'PointRimExtension';

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	override getShaders(this: any, extension: PointRimExtension): any {
		// A tile's lines and areas get the extension too; only points have a radius.
		if (!(this instanceof ScatterplotLayer)) return null;
		return {
			inject: {
				'vs:#decl': 'out float kmOuterPx;',
				'vs:#main-end': 'kmOuterPx = outerRadiusPixels;',
				'fs:#decl': 'in float kmOuterPx;',
				'fs:DECKGL_FILTER_COLOR': shader(extension.opts.colour)
			}
		};
	}
}

/** A point layer config marked `darkRim`, with its rim. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withPointRim(config: any, colour: Rgb): any {
	return {
		...config,
		depthTest: true,
		extensions: [...(config.extensions ?? []), new PointRimExtension({ colour })],
		props: {
			...config.props,
			pointRadiusMinPixels: config.props.pointRadiusMinPixels + RIM_PX
		}
	};
}
