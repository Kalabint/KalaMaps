import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { flushSync } from 'svelte';
import { get } from 'svelte/store';
import type * as maplibregl from 'maplibre-gl';
import { PassesController, type Row } from '$lib/components/passes/passes.svelte';
import { selectedDevices } from '$lib/stores/devices';
import { clearPointRoute, pointRouteLoading, pointRoutePath } from '$lib/stores/pointRoute';
import type { ViewportManager } from '$lib/utils/viewport/ViewportManager';
import { fakeMap } from '../utils/fakeMap';

// What the Passes tool frames: the drive or drives asked for, never a track
// still loaded from before a new search.
const DEVICE = { serverId: 's1', deviceId: 7 };
const HOUR = 3_600_000;
const T0 = Date.parse('2030-01-01T00:00:00Z');

// Drive n runs one hour from T0 + n days, north-east from (8 + n/10, 47 + n/10).
const startOf = (n: number) => T0 + n * 24 * HOUR;
const driveAt = (ms: number) => Math.floor((ms - T0) / (24 * HOUR));
const trackOf = (n: number) =>
	[0, 1].map((i) => ({
		ts: startOf(n) + i * HOUR,
		lng: 8 + n / 10 + i / 100,
		lat: 47 + n / 10 + i / 100,
		speed: 30,
		course: 0,
		alt: 400
	}));
/** The bounds frameTracks asks for over these drives, margin 0.1. */
const boundsOf = (...drives: number[]) => {
	const pts = drives.flatMap(trackOf);
	const lng = pts.map((p) => p.lng);
	const lat = pts.map((p) => p.lat);
	const [w, e, s, n] = [Math.min(...lng), Math.max(...lng), Math.min(...lat), Math.max(...lat)];
	const [dx, dy] = [(e - w) * 0.1, (n - s) * 0.1];
	return [
		[w - dx, s - dy],
		[e + dx, n + dy]
	];
};

const passOf = (n: number) => ({
	...DEVICE,
	first: new Date(startOf(n) + HOUR / 4).toISOString(),
	last: new Date(startOf(n) + HOUR / 2).toISOString(),
	kmh: 30,
	drive: {
		day: new Date(startOf(n)).toISOString().slice(0, 10),
		startedAt: startOf(n),
		endedAt: startOf(n) + HOUR,
		durationS: 3600,
		distanceM: 1000,
		maxKmh: 50,
		cut: false
	}
});

const json = (body: unknown) => new Response(JSON.stringify(body));
/** Drive-panel track requests (the finest tier) of these drives wait to be released. */
let held = new Map<number, (() => void) | null>();
const hold = (n: number) => held.set(n, null);

function fakeFetch(input: string): Promise<Response> {
	const url = new URL(input, 'http://test');
	const q = url.searchParams;
	if (url.pathname === '/api/passes')
		return Promise.resolve(json({ total: 3, passes: [0, 1, 2].map(passOf) }));
	if (url.pathname.endsWith('/extent')) {
		const n = driveAt(Date.parse(q.get('at')!));
		return Promise.resolve(
			json({
				extent: {
					from: new Date(startOf(n)).toISOString(),
					to: new Date(startOf(n) + HOUR).toISOString()
				},
				stats: {
					durationS: 3600,
					movingS: 3000,
					distanceKm: 1,
					avgKmh: 30,
					avgMovingKmh: 36,
					maxKmh: 50,
					points: 2
				},
				quality: null
			})
		);
	}
	const n = driveAt(Date.parse(q.get('from')!) + 1000);
	const res = () => json({ positions: trackOf(n), metadata: { detail: '8m' } });
	if (q.get('zoom') === '24' && held.has(n))
		return new Promise((done) => held.set(n, () => done(res())));
	return Promise.resolve(res());
}

const fit = vi.fn();
let ctrl: PassesController;
let detach: () => void;
let click: (lng: number) => void;

/** Lets the stubbed requests resolve and the effects run. */
async function settle() {
	for (let i = 0; i < 5; i++) {
		await vi.advanceTimersByTimeAsync(500);
		flushSync();
	}
}
const row = (n: number): Row => ctrl.rows.find((r) => r.startedAt === startOf(n))!;
const tap = async (n: number, ctrlKey = false) => {
	ctrl.driveMarks.tap(row(n), { ctrlKey } as MouseEvent);
	await settle();
};
const newSpot = async (lng: number) => {
	click(lng);
	await settle();
	// The click set the spot (it did not pick a drawn line).
	expect(ctrl.spot?.lng).toBe(lng);
};
const bounds = () => fit.mock.calls.map((c) => c[0]);
const loadedDrive = () => driveAt(get(pointRoutePath)[0].ts);

beforeEach(async () => {
	vi.useFakeTimers();
	vi.stubGlobal('fetch', vi.fn(fakeFetch));
	held = new Map();
	fit.mockClear();
	clearPointRoute();
	selectedDevices.setAll([DEVICE]);
	const fake = fakeMap(true);
	const map = Object.assign(fake.map, {
		getBounds: () => ({
			getWest: () => 7,
			getSouth: () => 46,
			getEast: () => 10,
			getNorth: () => 49
		}),
		// About a metre per pixel around the last click, which is at pixel 0,0.
		unproject: ([x, y]: [number, number]) => ({ lng: at.lng + x * 1e-5, lat: at.lat + y * 1e-5 })
	}) as maplibregl.Map;
	// Clicks land far from every drawn line, so each one sets the spot.
	let at = { lng: 0, lat: 45 };
	click = (lng) => {
		at = { lng, lat: 45 };
		fake.fire('click', { lngLat: at, point: { x: 0, y: 0 }, target: map });
	};
	const vm = { fitBoundsSettled: fit, userMoveCount: 0 } as unknown as ViewportManager;
	ctrl = new PassesController({ layerConfig: [], devices: [], viewport: () => vm });
	detach = ctrl.attach(map);
	await newSpot(8);
});

afterEach(() => {
	detach();
	ctrl.destroy();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

/** Marks drives 0 and 1: drive 0 is picked, then drive 1 ctrl-tapped. */
async function markTwo() {
	await tap(0);
	await tap(1, true);
}

describe('passes framing', () => {
	it('a new spot keeps the camera after several drives were marked', async () => {
		await markTwo();
		expect(bounds()).toEqual([boundsOf(0), boundsOf(0, 1)]);
		expect(loadedDrive()).toBe(1);
		fit.mockClear();

		await newSpot(8.5);
		expect(fit).not.toHaveBeenCalled();
	});

	it('a drive picked at the new spot is framed once, the earlier track never', async () => {
		await markTwo();
		await newSpot(8.5);
		fit.mockClear();

		await tap(2);
		expect(bounds()).toEqual([boundsOf(2)]);
	});

	it('a track arriving after the new spot is not framed', async () => {
		await tap(0);
		hold(1);
		await tap(1, true);
		fit.mockClear();

		await newSpot(8.5);
		expect(get(pointRouteLoading)).toBe(true);
		held.get(1)!();
		await settle();
		expect(loadedDrive()).toBe(1);
		expect(fit).not.toHaveBeenCalled();
	});

	it('a single picked drive is framed once, and a new spot keeps the camera', async () => {
		await tap(0);
		expect(bounds()).toEqual([boundsOf(0)]);
		fit.mockClear();

		await newSpot(8.5);
		expect(fit).not.toHaveBeenCalled();
	});

	it('tapping the picked row again frames it once more, when its new load lands', async () => {
		await tap(0);
		fit.mockClear();
		hold(0);

		await tap(0);
		expect(fit).not.toHaveBeenCalled();
		held.get(0)!();
		await settle();
		expect(bounds()).toEqual([boundsOf(0)]);
	});

	it.each([
		['the drive marked last', 1, 0],
		['the drive marked first', 0, 1]
	])('unmarking %s frames the one that remains', async (_, unmarked, left) => {
		await markTwo();
		fit.mockClear();

		await tap(unmarked, true);
		expect(bounds()).toEqual([boundsOf(left)]);
	});
});
