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
import { decimateIdx } from '$lib/utils/flybyCorridor';

/**
 * Casing 8 px, core 5 px: the outline the eye sees is the MARGIN either side of
 * the core, so 8 leaves 1.5 px per side. Halving the width value instead (11 ->
 * 5.5) leaves 0.25 px and no outline.
 */
export const CASING_WIDTH = 8;
export const CASING_COLOR: [number, number, number, number] = [0, 0, 0, 235];
export const CORE_WIDTH = 5;
/**
 * The casing on the dark map (mapPalette.ts): light, because the dark ends of the
 * speed scale are as dark as the ground and a black edge does not part them.
 */
export const CASING_COLOR_DARK_MAP: [number, number, number, number] = [228, 231, 238, 220];

/** A layer config as the dark map draws it: casings change colour, all else stays. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function onDarkMap(config: any): any {
	return config.casing
		? {
				...config,
				getColor: CASING_COLOR_DARK_MAP,
				updateTriggers: { ...config.updateTriggers, getColor: 'dark-map' }
			}
		: config;
}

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
		casing: true,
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
 * A driven line's segments from the device's own fixes, oldest first: thinned to
 * COORD_STEP_M, ending at the newest fix, no zero-length segment. Each carries
 * the speed of the fix it ends at.
 */
export function drivenSegments(
	fixes: readonly { lon: number; lat: number; kmh: number }[]
): TrackSegment[] {
	const coords = fixes.map((f): [number, number] => [f.lon, f.lat]);
	const out: TrackSegment[] = [];
	let from: [number, number] | null = null;
	for (const i of decimateIdx(coords)) {
		const to = coords[i];
		if (from && (from[0] !== to[0] || from[1] !== to[1]))
			out.push({ idx: out.length, path: [from, to], speed: fixes[i].kmh });
		from = to;
	}
	return out;
}

/** The trip line's pair for a line that is still being driven. */
export function drivenLineLayers(
	idPrefix: string,
	segments: TrackSegment[],
	getColor?: (d: TrackSegment) => [number, number, number, number]
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
): any[] {
	if (!segments.length) return [];
	// Cased per segment: on a real GPU the joints of one joined casing drew a
	// black wedge off the last segment, which the 2-point core paths did not.
	return [
		casingLayer(`${idPrefix}-casing`, segments),
		coreLayer(`${idPrefix}-core`, segments, getColor)
	];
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
