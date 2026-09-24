/**
 * The historical track point cloud: the /api/v1/mvt tiles, coloured by speed
 * and clickable to pick the trip a point belongs to.
 *
 * Lifted out of map/+page.svelte so route-analysis can show the same points.
 * Its corridor's 'trip' source IS a point route, and the only way to select one
 * there was a URL deep link.
 */
import { DataFilterExtension } from '@deck.gl/extensions';
import { formatISO, isValid } from 'date-fns';
import { turboColor } from '$lib/utils/colormap';
import { deviceRefKey, encodeDeviceRefs } from '$lib/deviceRef';
import { deviceRgb } from '$lib/utils/deviceColor';

/** Minimal shape of an MVT vector-tile feature as seen by deck.gl accessors. */
export interface MvtFeature {
	properties?: { server_id?: string; deviceid?: number; speed?: number; timestamp?: number };
}

export interface DeviceRef {
	serverId: string;
	deviceId: number;
}

// MVT feature speed is KNOTS (D-CONV). 4-knot buckets, knots -> km/h at x1.85
// (not the shared KNOTS_TO_KMH 1.852), normalized over 0..200 km/h.
export function getColorForSpeed(
	speed: number | undefined | null
): [number, number, number, number] {
	if (speed === undefined || speed === null) return [0, 124, 191, 204];
	const bucket = Math.min(Math.max(0, Math.floor(speed / 4)), 50);
	return turboColor((bucket * 4 * 1.85) / 200, 204);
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

export function trackPointsUrl(
	baseUrl: string,
	devices: DeviceRef[],
	tStart: Date,
	tEnd: Date,
	densityFactor: number
): string {
	if (!baseUrl || devices.length === 0 || !isValid(tStart) || !isValid(tEnd)) return '';
	const q = [
		`device_ids=${encodeDeviceRefs(devices)}`,
		`t_start=${encodeURIComponent(formatISO(tStart))}`,
		`t_end=${encodeURIComponent(formatISO(tEnd))}`,
		`density_factor=${densityFactor}`
	].join('&');
	return `${baseUrl}/api/v1/mvt/{z}/{x}/{y}.mvt?${q}`;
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

/** speed: turbo by speed. device: each device's fixed colour; device-dim: that colour 75 % grey, alpha 60. */
export type TrackColor = 'speed' | 'device' | 'device-dim';

export function buildTrackPointsConfig(opts: {
	url: string;
	keys: Set<string>;
	visible: boolean;
	color?: TrackColor;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
}): any {
	const { url, keys, visible, color = 'speed' } = opts;
	const selected = (f: MvtFeature) => mvtFeatureSelected(f, keys);
	const dim = color === 'device-dim';
	const colorOf = (f: MvtFeature): [number, number, number, number] => {
		if (color === 'speed') return getColorForSpeed(f?.properties?.speed);
		const p = f?.properties;
		const [r, g, b] = deviceRgb({ serverId: String(p?.server_id), deviceId: Number(p?.deviceid) });
		if (!dim) return [r, g, b, 204];
		const m = (v: number) => Math.round(v * 0.25 + 136 * 0.75);
		return [m(r), m(g), m(b), 60];
	};
	return {
		id: 'device-tracks-mvt',
		type: 'MVTLayer',
		visible: visible && !!url,
		props: {
			data: url,
			binary: true,
			pointType: 'circle',
			filled: true,
			getFillColor: (f: MvtFeature) => (selected(f) ? colorOf(f) : [0, 0, 0, 0]),
			getLineColor: (f: MvtFeature) => (selected(f) ? colorOf(f) : [0, 0, 0, 0]),
			getLineWidth: (f: MvtFeature) => (selected(f) ? 3 : 0),
			lineWidthMinPixels: 1,
			getFilterValue: (f: MvtFeature) => (selected(f) ? 1 : 0),
			filterRange: [1, 1],
			pointRadiusMinPixels: 2
		},
		extensions: [new DataFilterExtension({ filterSize: 1 })],
		updateTriggers: {
			getFillColor: [keys, color],
			getLineColor: [keys, color],
			getLineWidth: [keys],
			getFilterValue: [keys],
			data: [url]
		},
		pickable: true
	};
}
