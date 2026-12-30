/**
 * The historical track point cloud: the /api/v1/mvt tiles, coloured by speed
 * and clickable to pick the trip a point belongs to.
 *
 * Lifted out of map/+page.svelte so route-analysis can show the same points.
 * Its corridor's 'trip' source IS a point route, and the only way to select one
 * there was a URL deep link.
 */
import { DataFilterExtension } from '@deck.gl/extensions';
import { parse, type Loader, type LoaderOptions } from '@loaders.gl/core';
import { formatISO, isValid } from 'date-fns';
import { cacheableRange } from '$lib/utils/cacheRange';
import { turboColor } from '$lib/utils/colormap';
import { deviceRefKey, encodeDeviceRefs } from '$lib/deviceRef';
import { deviceRgb, ownColorsStamp } from '$lib/utils/deviceColor';
import { PointOrderExtension } from '$lib/utils/pointOrder';
import type { BinaryPoints } from '$lib/utils/tileTrail';
import { FadeMVTLayer, TileFadeExtension } from '$lib/utils/tileFade';
import { trackTile, unpackingTile } from '$lib/utils/trackTiles';

/** Minimal shape of an MVT vector-tile feature as seen by deck.gl accessors. */
export interface MvtFeature {
	properties?: { server_id?: string; deviceid?: number; speed?: number; timestamp?: number };
}

export interface DeviceRef {
	serverId: string;
	deviceId: number;
}

/** By bucket: a tile asks for its thousands of points at once. */
const speedColors: [number, number, number, number][] = [];

// MVT feature speed is KNOTS (D-CONV). 4-knot buckets, knots -> km/h at x1.85
// (not the shared KNOTS_TO_KMH 1.852), normalized over 0..200 km/h.
export function getColorForSpeed(
	speed: number | undefined | null
): [number, number, number, number] {
	if (speed === undefined || speed === null) return [0, 124, 191, 204];
	const bucket = Math.min(Math.max(0, Math.floor(speed / 4)), 50);
	return (speedColors[bucket] ??= turboColor((bucket * 4 * 1.85) / 200, 204));
}

/** True when a feature's (server_id, deviceid) is in the current selection. */
export function mvtFeatureSelected(feature: MvtFeature, keys: Set<string>): boolean {
	const p = feature?.properties;
	if (!p || p.deviceid === undefined || p.server_id === undefined) return false;
	return keys.has(deviceRefKey({ serverId: p.server_id, deviceId: p.deviceid }));
}

/**
 * The device and timestamp a point route would be built from, or null.
 *
 * The tile carries every AUTHORIZED device (the MVT route builds its pair set
 * from allowedDevices, not the picker) and deck.gl picks features the
 * DataFilterExtension has filtered out, so the selection is re-checked here.
 */
export function pointRouteTarget(
	feature: MvtFeature,
	keys: Set<string>
): { deviceId: number; serverId: string; ts: number } | null {
	if (!mvtFeatureSelected(feature, keys)) return null;
	const p = feature?.properties;
	const deviceId = Number(p?.deviceid);
	const ts = Number(p?.timestamp);
	if (!Number.isFinite(deviceId) || !Number.isFinite(ts)) return null;
	return { deviceId, serverId: String(p?.server_id ?? ''), ts };
}

/**
 * In the tile's address. Count it up when the server picks a tile's points differently: the
 * browser keeps tiles for an hour, and ones picked by two rules do not nest.
 */
const TILE_RULE = 2;

export function trackPointsUrl(
	baseUrl: string,
	devices: DeviceRef[],
	tStart: Date,
	tEnd: Date,
	densityFactor: number,
	/** tileRevision: another address for the same view once more of it is there. */
	revision = 0
): string {
	if (!baseUrl || devices.length === 0 || !isValid(tStart) || !isValid(tEnd)) return '';
	[tStart, tEnd] = cacheableRange(tStart, tEnd);
	const q = [
		`device_ids=${encodeDeviceRefs(devices)}`,
		`t_start=${encodeURIComponent(formatISO(tStart))}`,
		`t_end=${encodeURIComponent(formatISO(tEnd))}`,
		`density_factor=${densityFactor}`,
		`rule=${TILE_RULE}`,
		...(revision ? [`rev=${revision}`] : [])
	].join('&');
	return `${baseUrl}/api/v1/mvt/{z}/{x}/{y}.mvt?${q}`;
}

/**
 * The layer's `fetch`: the tile's bytes from the store the fog shares, parsed with the layer's own
 * loaders as deck.gl's default does.
 */
export function fetchTrackPoints(
	url: string,
	o: {
		layer: { props: { loaders?: Loader[] } };
		loaders?: Loader[];
		loadOptions?: LoaderOptions;
		signal?: AbortSignal;
	}
): Promise<unknown> {
	const loaders = o.loaders ?? o.layer.props.loaders ?? [];
	return unpackingTile(
		url,
		trackTile(url, o.signal).then((bytes) => parse(bytes, loaders, o.loadOptions))
	);
}

/**
 * Tile density factor.
 *
 * 0.1, NOT a larger value: the factor multiplies the TIER's distance, and a tier
 * serves a BAND of zooms (tier 5 = 32 m covers z14-z17). Inside a band the tier's
 * spacing doubles per zoom step, so at factor 1.0 it is 2.5 px at the band's
 * min_zoom but 39 px at the top. The 0.1 is what compensates: measured at lat 47
 * it gives 0.25 px at z6-z12 and 0.98-3.9 px at z15-z19. Raising it to 0.3 was
 * tried and REVERTED, 5.9 px at z16 and 11.8 px at z17, visibly sparse tracks.
 *
 * The real fix is a tolerance derived from the zoom rather than from the tier
 * (target_px * tile_span_3857 / 512), which would hold one pixel everywhere
 * instead of sweeping 0.25 -> 3.9 px across the ladder.
 */
export const DENSITY_FACTOR = 0.1;

/** speed: turbo by speed; device: each device's fixed colour (deviceColor). */
export type TrackColor = 'speed' | 'device';

interface DeviceStyle {
	on: boolean;
	rgba: [number, number, number, number];
}
const HIDDEN: [number, number, number, number] = [0, 0, 0, 0];

/**
 * Each tile's content with the arrays deck draws from, and the selection and colour
 * mode they are filled for; they go with the tile.
 */
const styledTiles = new WeakMap<object, { style: string; data: object }>();

/**
 * The points' colour (fill and line) and filter value, filled in one loop from the
 * columns. Left to the accessors, deck.gl makes an object with a copy of all
 * properties per point and per attribute, which stalls the map as tiles arrive.
 */
function pointArrays(
	points: BinaryPoints,
	colorOf: (f: MvtFeature) => [number, number, number, number],
	filterOf: (f: MvtFeature) => number
) {
	const { positions, featureIds, numericProps, properties } = points;
	const n = positions.value.length / positions.size;
	const ids = numericProps.deviceid?.value;
	const speeds = numericProps.speed?.value;
	// The array type deck.gl makes for a unorm8 colour itself; it warns at any other.
	const colors = new Uint8ClampedArray(4 * n);
	const filter = new Float32Array(n);
	const p: NonNullable<MvtFeature['properties']> = {};
	const feature: MvtFeature = { properties: p };
	for (let i = 0; i < n; i++) {
		// As deck.gl builds a feature: a numeric column wins over the feature's own properties.
		const own = properties[featureIds.value[i]] as MvtFeature['properties'];
		p.server_id = own?.server_id;
		p.deviceid = ids ? ids[i] : own?.deviceid;
		p.speed = speeds ? speeds[i] : own?.speed;
		const rgba = colorOf(feature);
		for (let c = 0; c < 4; c++) colors[4 * i + c] = rgba[c];
		filter[i] = filterOf(feature);
	}
	const color = { value: colors, size: 4 };
	return {
		getFillColor: color,
		getLineColor: color,
		getFilterValue: { value: filter, size: 1 }
	};
}

export function buildTrackPointsConfig(opts: {
	url: string;
	keys: Set<string>;
	visible: boolean;
	color?: TrackColor;
	/** Extruded layers share the map: the points write no depth, or they would cut into them. */
	under3d?: boolean;
	/** The fog is on too: a new period or device set shows once its view is in, as the fog's does. */
	together?: boolean;
	/** Told when the points start and stop waiting for tiles of the view. */
	onLoading?: (loading: boolean) => void;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
}): any {
	const {
		url,
		keys,
		visible,
		color = 'speed',
		under3d = false,
		together = false,
		onLoading
	} = opts;
	// Deck calls each accessor once per point; selection and device colour are
	// per device, so they are computed once per (server_id, deviceid) here.
	const devices = new Map<string | undefined, Map<number | undefined, DeviceStyle>>();
	const styleOf = (f: MvtFeature): DeviceStyle => {
		const p = f?.properties;
		let byId = devices.get(p?.server_id);
		if (!byId) devices.set(p?.server_id, (byId = new Map()));
		let st = byId.get(p?.deviceid);
		if (!st) {
			const on = mvtFeatureSelected(f, keys);
			const ref = { serverId: String(p?.server_id), deviceId: Number(p?.deviceid) };
			st = { on, rgba: on ? [...deviceRgb(ref), 204] : HIDDEN };
			byId.set(p?.deviceid, st);
		}
		return st;
	};
	const colorOf = (f: MvtFeature): [number, number, number, number] => {
		const st = styleOf(f);
		if (!st.on) return HIDDEN;
		return color === 'speed' ? getColorForSpeed(f?.properties?.speed) : st.rgba;
	};
	const filterOf = (f: MvtFeature) => (styleOf(f).on ? 1 : 0);
	const own = color === 'device' ? ownColorsStamp() : '';
	const style = `${color} ${[...keys].join()} ${own}`;
	// deck.gl takes ready arrays in a binary tile's `attributes` and then calls no accessor.
	// New content is new data to the sublayer, so another selection reaches it.
	const styleTile = (content: { points?: BinaryPoints } | null) => {
		if (!content?.points) return content;
		let tile = styledTiles.get(content);
		if (tile?.style !== style) {
			const attributes = pointArrays(content.points, colorOf, filterOf);
			tile = { style, data: { ...content, points: { ...content.points, attributes } } };
			styledTiles.set(content, tile);
		}
		return tile.data;
	};
	return {
		id: 'device-tracks-mvt',
		type: 'MVTLayer',
		layerClass: FadeMVTLayer,
		// The points lie on each other: DeckGLOverlay fades the layer on stackedAlpha.
		stacked: true,
		// One order across the tiles (pointOrder.ts).
		depthTest: !under3d,
		visible: visible && !!url,
		props: {
			data: url,
			fetch: fetchTrackPoints,
			wholeView: together,
			onLoading,
			// The store and the browser queue the requests. The points ask for a whole view at once, as the
			// fog does, which waits for those they have asked for.
			maxRequests: 32,
			binary: true,
			styleTile,
			pointType: 'circle',
			filled: true,
			getFillColor: colorOf,
			getLineColor: colorOf,
			// A constant: unselected points are filtered out and transparent.
			getLineWidth: 3,
			lineWidthMinPixels: 1,
			getFilterValue: filterOf,
			filterRange: [1, 1],
			pointRadiusMinPixels: 2
		},
		extensions: [
			new DataFilterExtension({ filterSize: 1 }),
			// By size where the points have a depth of their own, by alpha under extruded layers.
			new TileFadeExtension(under3d ? undefined : { bySize: true }),
			// After the fade: it reads the drawn alpha.
			...(under3d ? [] : [new PointOrderExtension()])
		],
		updateTriggers: {
			getFillColor: [keys, color],
			getLineColor: [keys, color],
			getFilterValue: [keys],
			data: [url]
		},
		pickable: true
	};
}
