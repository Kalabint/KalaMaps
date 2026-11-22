/**
 * The trip line: casing under a speed-coloured core, the pair /map draws over
 * the point cloud from trackPoints.ts. Same track, two renderings.
 *
 * Built from the TrackSegment array follow/pathClick.ts already produces for
 * /map, /trip-replay and /tripshare, so the segments and the chord gate stay
 * that module's business and only the deck config lives here.
 */
import type { TrackSegment } from '$lib/utils/follow/pathClick';
import { speedColorKmh } from '$lib/utils/colormap';

/**
 * Casing 8 px, core 5 px: the outline the eye sees is the MARGIN either side of
 * the core, so 8 leaves 1.5 px per side. Halving the width value instead (11 ->
 * 5.5) leaves 0.25 px and no outline.
 */
export const CASING_WIDTH = 8;
export const CASING_COLOR: [number, number, number, number] = [0, 0, 0, 235];
export const CORE_WIDTH = 5;

/** No history is not slow: a column with n = 0 carries no distribution. */
export const NO_DATA_COLOR: [number, number, number, number] = [130, 130, 130, 200];

const SHARED = {
	type: 'PathLayer',
	pickable: false,
	capRounded: true,
	jointRounded: true,
	// PIXELS, not PathLayer's default of metres. A metre-width line keeps
	// widening once the zoom makes 1 m exceed widthMinPixels, so both the casing
	// and its margin grew on zoom-in. An outline marks the line; it is not a
	// ground feature, so it holds its screen width at every zoom.
	widthUnits: 'pixels' as const
};

/**
 * Casing first, then core: the point cloud stays visible underneath, so the
 * trip needs its own outline to read against speed-coloured points, and with
 * the core speed-coloured too the black outline is what still separates them.
 *
 * Casing is ONE polyline, core is per-segment: only the core needs a colour per
 * fix, and one wide black path tessellates once instead of once per segment.
 *
 * `getColor` defaults to the segment's own speed; pass one to colour by
 * something else, which is how route-analysis paints the corridor's p50.
 */
export function trackLineLayers(opts: {
	idPrefix: string;
	casingPath: number[][];
	segments: TrackSegment[];
	getColor?: (d: TrackSegment) => [number, number, number, number];
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	extra?: Record<string, any>;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
}): any[] {
	const { idPrefix, casingPath, segments, getColor, extra } = opts;
	if (casingPath.length < 2) return [];
	return [
		casingLayer(`${idPrefix}-casing`, [{ path: casingPath }], extra),
		coreLayer(`${idPrefix}-core`, segments, getColor, extra)
	];
}

/**
 * The two halves of the pair, for a caller that draws many tracks in a few
 * layers (one casing and one core per group, the casings all under the cores):
 * `casings` holds one path per track.
 */
export function casingLayer(
	id: string,
	casings: { path: number[][] }[],
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	extra?: Record<string, any>
) {
	return {
		...SHARED,
		...extra,
		id,
		data: casings,
		getPath: (d: { path: number[][] }) => d.path,
		getColor: CASING_COLOR,
		getWidth: CASING_WIDTH
	};
}

export function coreLayer(
	id: string,
	segments: TrackSegment[],
	getColor?: (d: TrackSegment) => [number, number, number, number],
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	extra?: Record<string, any>
) {
	return {
		...SHARED,
		...extra,
		id,
		data: segments,
		getPath: (d: TrackSegment) => d.path,
		getColor: getColor ?? ((d: TrackSegment) => speedColorKmh(d.speed)),
		getWidth: CORE_WIDTH
	};
}

/**
 * A predicted path: the trip line in its speed colours, translucent, a forecast
 * drawn like the track it continues. `segments` are consecutive [from, to]
 * pairs. /map draws predict-path's answer through here, and so does a page that
 * holds the same prediction in its own geometry (live delta's corridor).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function predictionLayers(idPrefix: string, segments: TrackSegment[]): any[] {
	if (!segments.length) return [];
	return trackLineLayers({
		idPrefix,
		casingPath: [...segments.map((s) => s.path[0]), segments[segments.length - 1].path[1]],
		segments,
		extra: { opacity: 0.6 }
	});
}
