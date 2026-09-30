/**
 * Route analysis over a trip loaded coarser than the finest tier (a window over
 * WINDOW_ROW_CAP steps down). The chart's km axis stays the loaded trip's; finer
 * fixes are placed on it by time.
 *
 *  - map: trip-replay's LodTrackLoader, seeded with the loaded trip, refines the
 *    map's bbox on moveend while the zoom's tier is finer than the loaded one.
 *  - chart: a zoomed chart window is fetched at the finest tier under the cap,
 *    priced again on that geometry, and spliced into the trace and the strip.
 */

import { get, writable, type Readable } from 'svelte/store';
import type maplibregl from 'maplibre-gl';
import {
	LodTrackLoader,
	zoomBracket,
	type Rect,
	type TrackPoint,
	type ZoomBracketRange
} from '$lib/utils/follow/trackLod';
import { createBurstDebounce } from '$lib/utils/follow/refineScheduler';
import { kmAtTs } from '$lib/stores/analysisCursor';
import { decimateIdx } from '$lib/utils/flybyCorridor';
import { cumulativeKm, pointAtKm } from '$lib/utils/routeGeometry';
import { fetchRouteStatsChunked, type StatsPayload } from '$lib/utils/routeStatsChunked';
import type { SpeedPositionRow } from '$lib/components/stats/routeChart';

type Timeline = { ts: number; km: number }[];

/** Epoch ms at `km` on a timeline ascending in both; clamped to its ends. */
export function tsAtKm(timeline: Timeline, km: number): number | null {
	if (!timeline.length) return null;
	if (km <= timeline[0].km) return timeline[0].ts;
	const last = timeline[timeline.length - 1];
	if (km >= last.km) return last.ts;
	let lo = 0;
	let hi = timeline.length - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (timeline[mid].km <= km) lo = mid;
		else hi = mid;
	}
	const a = timeline[lo];
	const b = timeline[hi];
	const span = b.km - a.km;
	return span > 0 ? a.ts + ((km - a.km) / span) * (b.ts - a.ts) : a.ts;
}

/** [lng, lat] at `ts` on a time-ordered track, linear between fixes; clamped to its ends. */
export function pointAtTs(track: TrackPoint[], ts: number): [number, number] | null {
	if (!track.length) return null;
	if (ts <= track[0].ts) return [track[0].lng, track[0].lat];
	const last = track[track.length - 1];
	if (ts >= last.ts) return [last.lng, last.lat];
	let lo = 0;
	let hi = track.length - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (track[mid].ts <= ts) lo = mid;
		else hi = mid;
	}
	const a = track[lo];
	const b = track[hi];
	const u = b.ts > a.ts ? (ts - a.ts) / (b.ts - a.ts) : 0;
	return [a.lng + u * (b.lng - a.lng), a.lat + u * (b.lat - a.lat)];
}

/**
 * `base` with every item inside [first, last] of `fine` (by `at`) replaced by
 * `fine`. Both ascending by `at`.
 */
export function spliceRange<T>(base: T[], fine: T[], at: (t: T) => number): T[] {
	if (fine.length < 2) return base;
	const a = at(fine[0]);
	const b = at(fine[fine.length - 1]);
	return [...base.filter((t) => at(t) < a), ...fine, ...base.filter((t) => at(t) > b)];
}

/**
 * Move `cum_km` of stats positions priced on a stretch onto the chart's axis:
 * stretch km -> time (the stretch's own cum/ts) -> axis km (the timeline).
 */
export function positionsOnAxis<P extends { cum_km: number }>(
	positions: P[],
	stretchCum: ArrayLike<number>,
	stretchTs: number[],
	timeline: Timeline
): P[] {
	const line = stretchTs.map((ts, i) => ({ km: stretchCum[i], ts }));
	return positions.map((p) => {
		const ts = tsAtKm(line, p.cum_km);
		const km = ts === null ? null : kmAtTs(timeline, ts);
		return km === null ? p : { ...p, cum_km: km };
	});
}

/**
 * The map point for axis km `km`: on a trip, the drawn line at the time the
 * timeline gives for that km; otherwise the chart's own geometry at that km.
 */
export function markerAt(
	km: number,
	trip: { timeline: Timeline } | null,
	drawn: TrackPoint[],
	coords: [number, number][] | null,
	cum: Float64Array | null
): [number, number] | null {
	if (trip && drawn.length) {
		const ts = tsAtKm(trip.timeline, km);
		return ts === null ? null : pointAtTs(drawn, ts);
	}
	return coords && cum ? pointAtKm(coords, cum, km) : null;
}

export type LayerTier = ZoomBracketRange & { layerName: string };

export interface DetailTrip {
	serverId: string;
	deviceId: number;
	from: number;
	to: number;
	/** Tier the trip loaded at, e.g. "128m". */
	detail: string;
	loaded: TrackPoint[];
	timeline: Timeline;
}

export interface ChartDetail {
	/** Chart window it covers, axis km. */
	view: [number, number];
	/** The stats params it was priced with. */
	paramsKey: string;
	detail: string;
	trail: { km: number; kmh: number; ts: number }[];
	positions: SpeedPositionRow[];
}

type TrackBody = { positions: TrackPoint[]; metadata: { detail: string } };

async function fetchTrack(
	t: DetailTrip,
	from: Date,
	to: Date,
	zoom: number,
	signal: AbortSignal,
	bbox?: Rect
): Promise<TrackBody> {
	const qs = new URLSearchParams({
		from: from.toISOString(),
		to: to.toISOString(),
		zoom: String(zoom)
	});
	if (t.serverId) qs.set('server', t.serverId);
	if (bbox) qs.set('bbox', `${bbox.west},${bbox.south},${bbox.east},${bbox.north}`);
	const res = await fetch(`/api/trip-replay/${t.deviceId}?${qs}`, { signal });
	if (!res.ok) throw new Error(await res.text());
	return res.json();
}

const CHART_DEBOUNCE_MS = 300;
/** zoom that resolves to the finest tier; the server steps it down to the window cap. */
const FINEST_ZOOM = 24;

export function createTripDetail(layerConfig: LayerTier[]) {
	const finest = layerConfig[layerConfig.length - 1]?.layerName ?? '';
	const line = writable<TrackPoint[] | null>(null);
	const chart = writable<ChartDetail | null>(null);
	let trip: DetailTrip | null = null;
	let tripKey = '';
	let map: maplibregl.Map | null = null;
	/** Loader output once a viewport patch is merged in; null while it is the loaded trip alone. */
	let refined: TrackPoint[] | null = null;

	const loader = new LodTrackLoader({
		layerConfig,
		fetchWindow: async (from, to, zoom, signal, bbox) => {
			if (!trip) throw new Error('No trip');
			const body = await fetchTrack(trip, from, to, zoom, signal, bbox);
			return { positions: body.positions, detail: body.metadata.detail };
		},
		onData: (pos, _detail, base) => {
			if (!trip) return;
			refined = pos === base ? null : pos;
			showLine();
		}
	});

	/** The map's zoom draws a finer tier than the trip loaded at ("32m" vs "128m"). */
	function finerThanLoaded(): boolean {
		if (!map || !trip) return false;
		const b = zoomBracket(layerConfig, Math.round(map.getZoom()));
		const tier = b < layerConfig.length ? layerConfig[b].layerName : finest;
		return parseFloat(tier) < parseFloat(trip.detail);
	}

	function showLine(): void {
		line.set(finerThanLoaded() ? refined : null);
	}

	function refineLine(): void {
		showLine();
		if (!map || !finerThanLoaded()) return;
		const b = map.getBounds();
		loader.requestVisible(
			{ west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() },
			map.getZoom()
		);
	}
	const lineRefine = createBurstDebounce(refineLine);
	const onMoveEnd = () => lineRefine.schedule();

	let chartCtl: AbortController | null = null;
	let chartTimer: ReturnType<typeof setTimeout> | null = null;

	function dropChart(): void {
		if (chartTimer) clearTimeout(chartTimer);
		chartTimer = null;
		chartCtl?.abort();
		chartCtl = null;
		chart.set(null);
	}

	async function refineChart(
		view: [number, number],
		params: Record<string, unknown>,
		paramsKey: string
	): Promise<void> {
		const t = trip;
		if (!t) return;
		const t0 = tsAtKm(t.timeline, view[0]);
		const t1 = tsAtKm(t.timeline, view[1]);
		if (t0 === null || t1 === null) return;
		chartCtl?.abort();
		const ctl = new AbortController();
		chartCtl = ctl;
		try {
			const body = await fetchTrack(
				t,
				new Date(t0 - 1000),
				new Date(t1 + 1000),
				FINEST_ZOOM,
				ctl.signal
			);
			const pts = body.positions;
			if (pts.length < 2) return;
			const all = pts.map((p) => [p.lng, p.lat] as [number, number]);
			const keep = decimateIdx(all);
			const coords = keep.map((i) => all[i]);
			const cum = cumulativeKm(coords);
			const payload = await fetchRouteStatsChunked<
				SpeedPositionRow,
				StatsPayload<SpeedPositionRow>
			>(coords, cum, params, { signal: ctl.signal });
			if (chartCtl !== ctl || trip !== t) return;
			chart.set({
				view,
				paramsKey,
				detail: body.metadata.detail,
				trail: pts.map((p) => ({
					km: kmAtTs(t.timeline, p.ts) ?? view[0],
					kmh: p.speed,
					ts: p.ts
				})),
				positions: positionsOnAxis(
					payload.positions,
					cum,
					keep.map((i) => pts[i].ts),
					t.timeline
				)
			});
		} catch {
			/* aborted or failed: the chart keeps the loaded trip */
		}
	}

	return {
		/** The map line to draw in place of the loaded trip; null = draw the loaded trip. */
		line: { subscribe: line.subscribe } as Readable<TrackPoint[] | null>,
		/** Finer trace and stats for the zoomed chart window; null = the loaded trip's. */
		chart: { subscribe: chart.subscribe } as Readable<ChartDetail | null>,

		/** The trip on screen. Null, or one loaded at the finest tier, turns both off. */
		setTrip(next: DetailTrip | null): void {
			const use = next && next.detail && next.detail !== finest ? next : null;
			const key = use ? `${use.serverId}:${use.deviceId}:${use.from}:${use.to}:${use.detail}` : '';
			if (key === tripKey && (!use || use.loaded === trip?.loaded)) {
				if (use) trip = use;
				return;
			}
			tripKey = key;
			trip = use;
			refined = null;
			line.set(null);
			dropChart();
			if (!use) return;
			loader.seedOverview(
				use.loaded,
				use.detail,
				new Date(use.from - 1000),
				new Date(use.to + 1000)
			);
			refineLine();
		},

		/** MapWorkspace's onmapready: refine on every settled camera. */
		attachMap(m: maplibregl.Map): () => void {
			map = m;
			m.on('moveend', onMoveEnd);
			refineLine();
			return () => {
				lineRefine.cancel();
				m.off('moveend', onMoveEnd);
				map = null;
			};
		},

		/** The chart's zoom window (axis km, null = whole trip) and the stats params it shows. */
		setChartView(view: [number, number] | null, params: Record<string, unknown>): void {
			if (chartTimer) clearTimeout(chartTimer);
			chartTimer = null;
			if (!trip || !view) {
				dropChart();
				return;
			}
			const paramsKey = JSON.stringify(params);
			const cur = get(chart);
			if (cur && cur.paramsKey !== paramsKey) chart.set(null);
			else if (cur && cur.detail === finest && view[0] >= cur.view[0] && view[1] <= cur.view[1])
				return;
			chartTimer = setTimeout(() => void refineChart(view, params, paramsKey), CHART_DEBOUNCE_MS);
		},

		destroy(): void {
			lineRefine.cancel();
			dropChart();
			loader.destroy();
		}
	};
}
