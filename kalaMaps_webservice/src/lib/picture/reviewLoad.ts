/**
 * A review's track, read through the code Replay and the shared page use
 * (trackLod.ts, /api/trip-replay): a skeleton of the whole period and finer
 * patches for what a map or a picture shows.
 */
import {
	LodTrackLoader,
	bracketMetres,
	detailMetres,
	type Rect,
	type TrackPoint,
	type ZoomBracketRange
} from '$lib/utils/follow/trackLod';
import { fetchTrackWindow } from '$lib/utils/tripReplayApi';
import type { DeviceRef } from '$lib/deviceRef';
import { frameZoom, waysOf, type Bounds, type Ways } from './reviewTrack';

/**
 * The skeleton is asked as a box round the world: a window without a box is cut
 * to 10,000 points, which leaves ten years at 32 km and most short drives out.
 */
const WORLD: Rect = { west: -180, east: 180, south: -85, north: 85 };
const DAY_MS = 86_400_000;

/** The zoom of the skeleton by the length of the period: 128 m, 256 m, 1 km. */
const skeletonZoom = (days: number) => (days <= 62 ? 11 : days <= 750 ? 10 : 8);

export interface ReviewTrackSource {
	/** The whole period, what its frames are taken from. */
	base: Ways;
	/** Asks for finer points of what a map shows; they come through `onLines`. */
	show: (view: Rect, zoom: number) => void;
	/** The ways for a picture that shows `bounds`, and the grid to count them on. */
	frame: (bounds: Bounds | null) => Promise<Ways & { cell: number }>;
}

export async function loadReviewTrack({
	layers,
	ref,
	from,
	to,
	signal,
	onLines
}: {
	layers: ZoomBracketRange[];
	ref: DeviceRef;
	from: Date;
	to: Date;
	signal: AbortSignal;
	onLines: (ways: Ways) => void;
}): Promise<ReviewTrackSource> {
	const fetchWindow = (f: Date, t: Date, zoom: number, abort: AbortSignal, bbox?: Rect) =>
		fetchTrackWindow(ref.deviceId, ref.serverId, f, t, zoom, { signal: abort, bbox });
	const days = (to.getTime() - from.getTime()) / DAY_MS;
	const read = await fetchWindow(from, to, skeletonZoom(days), signal, WORLD);
	const metres = detailMetres(read.detail);
	const loader = (onData: (points: TrackPoint[]) => void) => {
		const made = new LodTrackLoader({ layerConfig: layers, fetchWindow, onData });
		made.seedOverview(read.positions, read.detail, from, to);
		return made;
	};
	/** A coarser patch would take the place of finer points. */
	const finer = (zoom: number) => bracketMetres(layers, zoom) < metres;
	let seeded = false;
	const view = loader((points) => {
		if (seeded) onLines(waysOf(points, metres));
	});
	seeded = true;
	signal.addEventListener('abort', () => view.destroy(), { once: true });
	return {
		base: waysOf(read.positions, metres),
		show: (rect, zoom) => {
			if (!signal.aborted && finer(zoom)) void view.requestVisible(rect, zoom);
		},
		frame: async (bounds) => {
			const zoom = bounds ? frameZoom(bounds) : 0;
			const own = loader(() => {});
			if (bounds && finer(zoom)) {
				const [[west, south], [east, north]] = bounds;
				await own.requestVisible({ west, south, east, north }, zoom);
			}
			return { ...waysOf(own.positions, metres), cell: bracketMetres(layers, zoom) };
		}
	};
}
