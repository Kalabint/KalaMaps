/**
 * The trip line: casing under a speed-coloured core, the pair /map draws over
 * the point cloud from trackPoints.ts. Same track, two renderings.
 *
 * Built from the TrackSegment array follow/pathClick.ts already produces for
 * /map, /trip-replay and /tripshare, so the segments and the chord gate stay
 * that module's business and only the deck config lives here.
 */
import { PathStyleExtension } from '@deck.gl/extensions';
import type { TrackSegment } from '$lib/utils/follow/pathClick';
import { speedColorKmh } from '$lib/utils/colormap';
import { roundBends, shapeIdx } from '$lib/utils/drivenShape';
import { chevronConfig } from '$lib/utils/chevronLayer';
import { TRIP_GAP_S } from '$lib/shared/trips';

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

/**
 * The edge on the dark map under a line that has no casing on the bright one, and
 * under the forecast, whose translucent core a light casing turns pale. A quieter
 * grey: contrast 4.9 to the ground, 5.1 to the Turbo colour of 0 km/h, 3.5 to
 * that of 200.
 */
export const EDGE_COLOR_DARK_MAP: [number, number, number] = [138, 143, 153];
/** A quarter of the way from the ground to the edge: under what is still ahead. */
const EDGE_AHEAD: [number, number, number] = [59, 61, 66];
/** The alpha of a core that is still ahead of the playhead, over that edge. */
const AHEAD_ALPHA = 130;
/** A core on an edge is at least this wide, to show its hue. */
const EDGED_CORE_MIN_PX = 3;
const EDGE_PX = 1.5;

/**
 * A line marked `darkEdge`: the edge and the core over it. The mark is true, or
 * tells which segments are still ahead; those stay fainter in both. `edgeButt` is
 * for a line that carries on from another: a round edge would cross that one's core.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function edged(config: any): any[] {
	const { props } = config;
	const ahead = typeof config.darkEdge === 'function' ? config.darkEdge : () => false;
	const core = Math.max(EDGED_CORE_MIN_PX, props.widthMinPixels);
	// Flat: deck compares a trigger's own entries, so a nested list would differ on every build.
	const updateTriggers = {
		...config.updateTriggers,
		getColor: [config.updateTriggers?.getColor, 'dark-map'].flat()
	};
	return [
		{
			...config,
			id: `${config.id}-edge`,
			pickable: false,
			autoHighlight: false,
			updateTriggers,
			props: {
				...props,
				...(config.edgeButt ? { capRounded: false } : {}),
				getColor: (d: TrackSegment) => (ahead(d) ? EDGE_AHEAD : EDGE_COLOR_DARK_MAP),
				// A width in metres cannot take a margin in pixels: half as wide again.
				getWidth: props.getWidth * 1.5,
				widthMinPixels: core + 2 * EDGE_PX,
				widthMaxPixels: props.widthMaxPixels + 2 * EDGE_PX
			}
		},
		{
			...config,
			updateTriggers,
			props: {
				...props,
				getColor: (d: TrackSegment) => {
					const [r, g, b] = props.getColor(d);
					return [r, g, b, ahead(d) ? AHEAD_ALPHA : 255];
				},
				widthMinPixels: core
			}
		}
	];
}

/** A layer config as the dark map draws it: the layers that stand for it there. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function onDarkMap(config: any): any[] {
	if (config.darkEdge) return edged(config);
	if (!config.casing) return [config];
	const getColor =
		config.casing === 'forecast'
			? // Each vertex keeps its alpha: fainter where fewer drives went.
				(d: { colors: number[][] }) => d.colors.map((c) => [...EDGE_COLOR_DARK_MAP, c[3]])
			: CASING_COLOR_DARK_MAP;
	return [
		{ ...config, getColor, updateTriggers: { ...config.updateTriggers, getColor: 'dark-map' } }
	];
}

/** A drive's line as Replay and the shared page draw it: per segment, `width` in metres
 *  held between `minPx` and `maxPx`. */
export function segmentProps(
	getColor: (d: TrackSegment) => number[],
	width: number,
	minPx: number,
	maxPx: number
) {
	return {
		getPath: (d: TrackSegment) => d.path,
		getColor,
		getWidth: width,
		widthMinPixels: minPx,
		widthMaxPixels: maxPx,
		capRounded: true,
		jointRounded: true
	};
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
		getColor:
			getColor ??
			// A fix without a speed has no place on the scale.
			((d: TrackSegment) => (Number.isFinite(d.speed) ? speedColorKmh(d.speed) : NO_DATA_COLOR)),
		getWidth: CORE_WIDTH
	};
}

/**
 * A driven line's segments from the device's own fixes, oldest first: through the
 * fixes its shape needs, bends rounded, ending at the newest fix, no zero-length
 * segment. Each carries the speed of the fix its hop ends at. Fixes with a time
 * more than TRIP_GAP_S apart are not joined, and `idx` skips there, so that the
 * chevrons break too.
 */
export function drivenSegments(
	fixes: readonly { lon: number; lat: number; kmh: number; t?: number }[]
): TrackSegment[] {
	const out: TrackSegment[] = [];
	let idx = 0;
	let start = 0;
	for (let end = 1; end <= fixes.length; end++) {
		const t0 = fixes[end - 1].t;
		const t1 = fixes[end]?.t;
		const silent = t0 !== undefined && t1 !== undefined && t1 - t0 > TRIP_GAP_S * 1000;
		if (end < fixes.length && !silent) continue;
		const run = fixes.slice(start, end);
		const coords = run.map((f): [number, number] => [f.lon, f.lat]);
		const kept = shapeIdx(
			coords,
			run.map((f) => f.kmh)
		).filter(
			(i, k, all) =>
				!k || coords[i][0] !== coords[all[k - 1]][0] || coords[i][1] !== coords[all[k - 1]][1]
		);
		roundBends(kept.map((i) => coords[i])).forEach((line, hop) => {
			const speed = run[kept[hop + 1]].kmh;
			for (let p = 1; p < line.length; p++)
				out.push({ idx: idx++, path: [line[p - 1], line[p]], speed });
		});
		idx++;
		start = end;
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
 * A driven line with its chevrons. No end marks: the drive is not over, and the
 * line starts where what is held of it does.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function drivenTrailLayers(idPrefix: string, segments: TrackSegment[]): any[] {
	if (!segments.length) return [];
	return [
		...drivenLineLayers(idPrefix, segments),
		chevronConfig(`${idPrefix}-chevrons`, { data: segments, ends: false })
	];
}

/** The head of a driven line: from the newest fix the vehicle has passed to where it is drawn. */
export function drivenHead(
	idPrefix: string,
	from: { lon: number; lat: number; kmh: number } | undefined,
	to: { lng: number; lat: number } | null
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
): any[] {
	if (!from || !to) return [];
	const path = [
		[from.lon, from.lat],
		[to.lng, to.lat]
	];
	return drivenLineLayers(idPrefix, [{ idx: 0, path, speed: from.kmh }]);
}

/**
 * A driven line's layers with its head around them: the head's casing under them, its
 * core over them, so that no casing lies across the line where the head begins.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withHead(line: any[], head: any[]): any[] {
	const [casing, ...core] = head;
	return casing ? [casing, ...line, ...core] : line;
}

/** Dashes along the whole path, not begun again at every vertex. */
const DASHES = [new PathStyleExtension({ dash: true, dashMode: 'path' })];

/** A hop of a forecast; `share` of the earlier drives went on over it (0 to 1). */
export type ForecastSegment = TrackSegment & { share?: number };

/** A way few drives took is fainter, never gone. */
const shareAlpha = (share = 1) => 0.3 + 0.7 * share;

/**
 * One forecast way: the trip line's pair, translucent, fainter where fewer drives
 * went. Casing and core are one path each with a colour per vertex: segments laid
 * end to end would each start their dashes afresh.
 */
function wayLayers(
	id: string,
	segments: ForecastSegment[],
	{ width = 1, dashed = false }: { width?: number; dashed?: boolean } = {}
) {
	const path = [...segments.map((s) => s.path[0]), segments[segments.length - 1].path[1]];
	const faded = (color: (s: ForecastSegment) => number[]) =>
		[...segments, segments[segments.length - 1]].map((s) => {
			const [r, g, b, a = 255] = color(s);
			return [r, g, b, Math.round(a * shareAlpha(s.share))];
		});
	const layer = (part: string, px: number, color: (s: ForecastSegment) => number[]) => ({
		...SHARED,
		id: `${id}-${part}`,
		data: [{ path, colors: faded(color) }],
		getPath: (d: { path: number[][] }) => d.path,
		getColor: (d: { colors: number[][] }) => d.colors,
		getWidth: px * width,
		opacity: 0.6,
		...(dashed ? { extensions: DASHES, dashUnits: 'pixels', getDashArray: [12, 10] } : {})
	});
	return [
		{ ...layer('casing', CASING_WIDTH, () => CASING_COLOR), casing: 'forecast' },
		layer('core', CORE_WIDTH, (s) => speedColorKmh(s.speed))
	];
}

/**
 * A predicted path: the trip line in its speed colours, translucent, a forecast
 * drawn like the track it continues. `segments` are consecutive [from, to]
 * pairs. /map draws predict-path's answer through here, and so does a page that
 * holds the same prediction in its own geometry (live delta's corridor).
 * `guess`: worked out from the statistics, no drive went this way as a whole, so
 * the line is dashed. `branches`: other ways, thin and dashed, under the main one.
 */
export function predictionLayers(
	idPrefix: string,
	segments: ForecastSegment[],
	{ guess = false, branches = [] }: { guess?: boolean; branches?: ForecastSegment[][] } = {}
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
): any[] {
	if (!segments.length) return [];
	return [
		...branches.flatMap((b, i) =>
			b.length ? wayLayers(`${idPrefix}-branch-${i}`, b, { width: 0.6, dashed: true }) : []
		),
		// An id of its own: deck.gl does not add the dash attributes to a layer that lives.
		...wayLayers(guess ? `${idPrefix}-guess` : idPrefix, segments, { dashed: guess })
	];
}
