import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { viewStateStore, registerCamera, commitViewState } from '$lib/stores/viewState';
import { carryQuery, keepsFollow } from '$lib/utils/urlCarry';
import { formatPeriod, parsePeriod } from '$lib/utils/urlState';

const from = new URL('http://h/insights/route-analysis?device=s1%3A7&src=route');
const tripFrom = new URL(
	'http://h/insights/route-analysis?device=s1%3A7&from=2026-03-01T10%3A00%3A00.000Z&to=2026-03-01T11%3A00%3A00.000Z&src=route'
);

const link = (path: string) => new URL(path, 'http://h');
/** What a link without a query gets; empty where nothing is added. */
const bare = (path: string, on: URL) => carryQuery(link(path), on) ?? new URLSearchParams();
const camera = { longitude: '7.5', latitude: '47', zoom: '12', pitch: '0', bearing: '10' };

describe('carryQuery', () => {
	beforeEach(() =>
		viewStateStore.set({ longitude: 7.5, latitude: 47, zoom: 12, pitch: 0, bearing: 10 })
	);

	it('takes device and the camera to pages that read them, nothing else', () => {
		for (const path of ['/map', '/trip-replay', '/insights', '/insights/fog']) {
			expect(Object.fromEntries(bare(path, from))).toEqual({
				device: 's1:7',
				longitude: '7.5',
				latitude: '47',
				zoom: '12',
				pitch: '0',
				bearing: '10'
			});
		}
	});

	it('adds nothing to other paths', () => {
		for (const path of ['/settings', '/settings/devices', '/mapx', '/']) {
			expect(bare(path, from).size).toBe(0);
			expect(bare(path, tripFrom).size).toBe(0);
		}
	});

	it('takes the trip window along only with a device and both ends', () => {
		for (const path of ['/map', '/trip-replay', '/insights/drives']) {
			const q = bare(path, tripFrom);
			expect(q.get('device')).toBe('s1:7');
			expect(q.get('from')).toBe('2026-03-01T10:00:00.000Z');
			expect(q.get('to')).toBe('2026-03-01T11:00:00.000Z');
		}
		for (const url of [
			'http://h/insights?from=2026-03-01T10%3A00%3A00.000Z&to=2026-03-01T11%3A00%3A00.000Z',
			'http://h/insights?device=s1%3A7&from=2026-03-01T10%3A00%3A00.000Z',
			'http://h/insights?device=s1%3A7&to=2026-03-01T11%3A00%3A00.000Z'
		]) {
			const q = bare('/map', new URL(url));
			expect(q.has('from') || q.has('to')).toBe(false);
		}
	});

	it('takes layers along as it stands, an empty value included', () => {
		for (const [layers, path] of [
			['fog,tracks', '/map'],
			['', '/insights/drives']
		]) {
			const q = bare(path, new URL(`http://h/insights?layers=${layers}`));
			expect(q.get('layers')).toBe(layers);
		}
		expect(bare('/settings', new URL('http://h/map?layers=fog')).size).toBe(0);
	});

	it('takes traffic where it takes layers', () => {
		const url = new URL('http://h/map?layers=traffic&traffic=flow');
		for (const path of ['/map', '/insights/drives']) {
			const q = bare(path, url);
			expect([q.get('layers'), q.get('traffic')]).toEqual(['traffic', 'flow']);
		}
		expect(bare('/settings', url).size).toBe(0);
		expect(bare('/map', new URL('http://h/map?layers=traffic')).has('traffic')).toBe(false);
	});

	it('leaves out a camera that was never written and a device that is not there', () => {
		viewStateStore.set({ longitude: 0, latitude: 0, zoom: 10, pitch: 0, bearing: 0 });
		expect(bare('/map', new URL('http://h/insights')).size).toBe(0);
	});

	it('adds the camera to a link with a query of its own, on every pair of pages', () => {
		const pages = ['/map', '/insights/live-delta', '/insights/route-analysis', '/trip-replay', '/insights/places'];
		for (const a of pages)
			for (const b of pages.filter((p) => p !== a)) {
				const q = carryQuery(link(`${b}?device=s1%3A7`), link(a));
				expect(Object.fromEntries(q!)).toEqual({ device: 's1:7', ...camera });
			}
		// Only the camera: what else the page left behind stays there.
		const q = carryQuery(link('/insights/live-delta?device=s1%3A8'), link('/map?layers=fog'));
		expect(q!.get('device')).toBe('s1:8');
		expect(q!.has('layers')).toBe(false);
	});

	it('leaves a link with its own view as it is', () => {
		for (const own of ['zoom=5', 'longitude=1&latitude=2', 'device=s1%3A7&from=a&to=b'])
			expect(carryQuery(link(`/insights/route-analysis?${own}`), link('/map'))).toBeNull();
	});

	it('leaves a page that writes its own query alone', () => {
		expect(carryQuery(link('/insights/drives?device=s1%3A7'), link('/insights/drives'))).toBeNull();
		expect(carryQuery(link('/settings/devices?x=1'), link('/map'))).toBeNull();
	});

	it('takes the camera of the map at the press, not the one last written', () => {
		const release = registerCamera(() => ({
			longitude: 8,
			latitude: 46,
			zoom: 16,
			pitch: 55,
			bearing: 120
		}));
		commitViewState();
		expect(get(viewStateStore)).toMatchObject({ zoom: 16, pitch: 55, bearing: 120 });
		const q = carryQuery(link('/insights/live-delta?device=s1%3A7'), link('/map'))!;
		expect([q.get('zoom'), q.get('pitch'), q.get('bearing')]).toEqual(['16', '55', '120']);
		release();
		viewStateStore.set({ longitude: 1, latitude: 1, zoom: 3, pitch: 0, bearing: 0 });
		commitViewState();
		expect(get(viewStateStore).zoom).toBe(3);
	});
});

describe('period', () => {
	it('round-trips and rejects anything that is not two dates', () => {
		const a = new Date('2026-01-01T00:00:00Z');
		const b = new Date('2026-02-01T00:00:00Z');
		expect(parsePeriod(formatPeriod(a, b))).toEqual([a, b]);
		for (const p of [null, '', '2026-01-01', 'x/y', '2026-01-01/x']) expect(parsePeriod(p)).toBe(null);
	});
});

describe('keepsFollow', () => {
	it('keeps the follow on the map and the insights tools', () => {
		for (const path of ['/map', '/insights', '/insights/live-delta', '/insights/drives'])
			expect(keepsFollow(path)).toBe(true);
	});

	it("keeps it on a device's own settings page, for the way back", () => {
		expect(keepsFollow('/settings/devices/a1b2:7')).toBe(true);
	});

	it('ends it everywhere else', () => {
		for (const path of ['/trip-replay', '/settings', '/settings/devices', '/mapx', '/'])
			expect(keepsFollow(path)).toBe(false);
	});
});
