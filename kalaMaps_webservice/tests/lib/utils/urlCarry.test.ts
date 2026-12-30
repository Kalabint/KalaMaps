import { describe, it, expect, beforeEach } from 'vitest';
import { viewStateStore } from '$lib/stores/viewState';
import { carryQuery, keepsFollow } from '$lib/utils/urlCarry';
import { formatPeriod, parsePeriod } from '$lib/utils/urlState';

const from = new URL('http://h/insights/route-analysis?device=s1%3A7&src=route');
const tripFrom = new URL(
	'http://h/insights/route-analysis?device=s1%3A7&from=2026-03-01T10%3A00%3A00.000Z&to=2026-03-01T11%3A00%3A00.000Z&src=route'
);

describe('carryQuery', () => {
	beforeEach(() =>
		viewStateStore.set({ longitude: 7.5, latitude: 47, zoom: 12, pitch: 0, bearing: 10 })
	);

	it('takes device and the camera to pages that read them, nothing else', () => {
		for (const path of ['/map', '/trip-replay', '/insights', '/insights/fog']) {
			expect(Object.fromEntries(carryQuery(path, from))).toEqual({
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
			expect(carryQuery(path, from).size).toBe(0);
			expect(carryQuery(path, tripFrom).size).toBe(0);
		}
	});

	it('takes the trip window along only with a device and both ends', () => {
		for (const path of ['/map', '/trip-replay', '/insights/drives']) {
			const q = carryQuery(path, tripFrom);
			expect(q.get('device')).toBe('s1:7');
			expect(q.get('from')).toBe('2026-03-01T10:00:00.000Z');
			expect(q.get('to')).toBe('2026-03-01T11:00:00.000Z');
		}
		for (const url of [
			'http://h/insights?from=2026-03-01T10%3A00%3A00.000Z&to=2026-03-01T11%3A00%3A00.000Z',
			'http://h/insights?device=s1%3A7&from=2026-03-01T10%3A00%3A00.000Z',
			'http://h/insights?device=s1%3A7&to=2026-03-01T11%3A00%3A00.000Z'
		]) {
			const q = carryQuery('/map', new URL(url));
			expect(q.has('from') || q.has('to')).toBe(false);
		}
	});

	it('takes layers along as it stands, an empty value included', () => {
		for (const [layers, path] of [
			['fog,tracks', '/map'],
			['', '/insights/drives']
		]) {
			const q = carryQuery(path, new URL(`http://h/insights?layers=${layers}`));
			expect(q.get('layers')).toBe(layers);
		}
		expect(carryQuery('/settings', new URL('http://h/map?layers=fog')).size).toBe(0);
	});

	it('takes traffic where it takes layers', () => {
		const url = new URL('http://h/map?layers=traffic&traffic=flow');
		for (const path of ['/map', '/insights/drives']) {
			const q = carryQuery(path, url);
			expect([q.get('layers'), q.get('traffic')]).toEqual(['traffic', 'flow']);
		}
		expect(carryQuery('/settings', url).size).toBe(0);
		expect(carryQuery('/map', new URL('http://h/map?layers=traffic')).has('traffic')).toBe(false);
	});

	it('leaves out a camera that was never written and a device that is not there', () => {
		viewStateStore.set({ longitude: 0, latitude: 0, zoom: 10, pitch: 0, bearing: 0 });
		expect(carryQuery('/map', new URL('http://h/insights')).size).toBe(0);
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
