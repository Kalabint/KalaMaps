import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get } from 'svelte/store';
import { layerSet, trafficUrl } from '$lib/utils/urlState';
import { trafficShow } from '$lib/stores/h3HeatmapStore';
import {
	editingEndpoint,
	mapClickHeld,
	pointRouteMode,
	travelTimeMode,
	activeMapMode,
	routingMode,
	setMapMode
} from '$lib/stores/ui';

// The URL writer goes through SvelteKit's replaceState; here, the history's.
vi.mock('$app/navigation', () => ({
	replaceState: (url: string) => history.replaceState({}, '', url),
	goto: vi.fn(),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));

const KNOWN = ['tracks', 'fog', 'heat'];
/** Writes land in a microtask, as one history entry. */
const settled = () => new Promise((r) => setTimeout(r, 0));
const param = () => new URL(location.href).searchParams.get('layers');

describe('the layers slice', () => {
	beforeEach(() => history.replaceState({}, '', '/map?device=s1%3A7'));

	it('writes the set sorted and reads it back', async () => {
		layerSet(KNOWN, []).write(new Set(['tracks', 'heat', 'fog']));
		await settled();
		expect(param()).toBe('fog,heat,tracks');
		expect(new URL(location.href).searchParams.get('device')).toBe('s1:7');
		expect(layerSet(KNOWN, []).read()).toEqual(new Set(['fog', 'heat', 'tracks']));
	});

	it('drops an unknown name on read', () => {
		const url = new URL('http://h/map?layers=fog,traffic,,tracks');
		expect(layerSet(KNOWN, []).read(url)).toEqual(new Set(['fog', 'tracks']));
	});

	it('removes the key for an empty set', async () => {
		history.replaceState({}, '', '/map?layers=fog');
		layerSet(KNOWN, []).write(new Set());
		await settled();
		expect(param()).toBeNull();
		expect(layerSet(KNOWN, []).read()).toEqual(new Set());
	});

	it('with a default: absent key is the default, and nothing on is an empty value', async () => {
		const s = layerSet(KNOWN, ['tracks']);
		expect(s.read()).toEqual(new Set(['tracks']));
		s.write(new Set());
		await settled();
		expect(param()).toBe('');
		expect(s.read()).toEqual(new Set());
		s.write(new Set(['tracks']));
		await settled();
		expect(param()).toBeNull();
	});
});

describe('the traffic key', () => {
	const traffic = () => new URL(location.href).searchParams.get('traffic');
	let link: ReturnType<typeof trafficUrl>;

	beforeEach(async () => {
		link?.leave();
		trafficShow.set('cells');
		await settled();
		link = trafficUrl(trafficShow);
	});

	it('sets the store from the URL at once, and writes changes', async () => {
		history.replaceState({}, '', '/map?layers=traffic&traffic=flow');
		link.arrive();
		expect(get(trafficShow)).toBe('flow');
		trafficShow.set('cells');
		await settled();
		expect(traffic()).toBeNull();
		trafficShow.set('flow');
		await settled();
		expect(traffic()).toBe('flow');
		expect(param()).toBe('traffic');
	});

	it('reads an absent or unknown value as cells, and drops the unknown one', async () => {
		for (const q of ['', '&traffic=streams']) {
			trafficShow.set('flow');
			history.replaceState({}, '', `/map?layers=traffic${q}`);
			link.arrive();
			expect(get(trafficShow)).toBe('cells');
			await settled();
			expect(traffic()).toBeNull();
			link.leave();
		}
	});

	it('goes with the layer and comes back with it, in one entry with layers', async () => {
		history.replaceState({}, '', '/map?layers=traffic&traffic=flow');
		link.arrive();
		const layers = layerSet(['traffic', 'fog'], []);
		layers.write(new Set(['fog']));
		link.hold(false);
		await settled();
		expect(param()).toBe('fog');
		expect(traffic()).toBeNull();
		expect(get(trafficShow)).toBe('flow');
		layers.write(new Set(['fog', 'traffic']));
		link.hold(true);
		await settled();
		expect(param()).toBe('fog,traffic');
		expect(traffic()).toBe('flow');
	});

	it('writes nothing while the layer is off or after the page left', async () => {
		history.replaceState({}, '', '/map');
		link.hold(false);
		trafficShow.set('flow');
		await settled();
		expect(traffic()).toBeNull();
		link.hold(true);
		await settled();
		link.leave();
		history.replaceState({}, '', '/statistics?traffic=flow');
		trafficShow.set('cells');
		await settled();
		expect(traffic()).toBe('flow');
	});
});

describe('setMapMode', () => {
	beforeEach(() => setMapMode(null));

	const modes = () => [get(routingMode), get(pointRouteMode), get(travelTimeMode)];

	it('turning one mode on turns the others off', () => {
		setMapMode('routing');
		expect(modes()).toEqual([true, false, false]);
		expect(get(activeMapMode)).toBe('routing');
		setMapMode('pointRoute');
		expect(modes()).toEqual([false, true, false]);
		setMapMode('travelTime');
		expect(modes()).toEqual([false, false, true]);
		expect(get(activeMapMode)).toBe('travelTime');
		setMapMode('routing');
		expect(modes()).toEqual([true, false, false]);
		setMapMode(null);
		expect(modes()).toEqual([false, false, false]);
		expect(get(activeMapMode)).toBeNull();
	});

	it('leaves the overlays alone', async () => {
		history.replaceState({}, '', '/map?layers=fog,tracks');
		setMapMode('routing');
		setMapMode('pointRoute');
		await settled();
		expect(param()).toBe('fog,tracks');
	});
});

describe('mapClickHeld', () => {
	beforeEach(() => {
		setMapMode(null);
		editingEndpoint.set(null);
	});

	it('is on while any mode is, or while a route endpoint is re-picked', () => {
		expect(get(mapClickHeld)).toBe(false);
		setMapMode('routing');
		expect(get(mapClickHeld)).toBe(true);
		setMapMode('pointRoute');
		expect(get(mapClickHeld)).toBe(true);
		setMapMode('travelTime');
		expect(get(mapClickHeld)).toBe(true);
		setMapMode(null);
		expect(get(mapClickHeld)).toBe(false);
		editingEndpoint.set('end');
		expect(get(mapClickHeld)).toBe(true);
	});
});
