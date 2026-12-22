import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';

// maplibre-gl needs WebGL; the markers only use Marker/LngLatBounds, so a stand-in.
vi.mock('maplibre-gl', () => {
	class Marker {
		el: HTMLElement;
		ll: [number, number] = [0, 0];
		constructor(o: { element: HTMLElement }) {
			this.el = o.element;
		}
		setLngLat(ll: [number, number]) {
			this.ll = ll;
			return this;
		}
		getLngLat() {
			return { lng: this.ll[0], lat: this.ll[1] };
		}
		addTo() {
			document.body.append(this.el);
			return this;
		}
		remove() {
			this.el.remove();
		}
	}
	class LngLatBounds {}
	return { default: { Marker, LngLatBounds } };
});

import LiveDeviceMarkers from '$lib/components/map/LiveDeviceMarkers.svelte';
import { followDevice, iconLayer_data, LiveData, type IconEntry } from '$lib/stores/shared';

const map = {
	project: ({ lng }: { lng: number }) => ({ x: lng * 1000, y: 0 }),
	getZoom: () => 18,
	on() {},
	off() {}
};
const entry = (serverId: string, name: string, x: number): IconEntry => ({
	coordinates: [x, 0],
	icon: 'marker',
	size: 20,
	color: [0, 0, 0, 255],
	deviceId: 1,
	serverId,
	category: 'default',
	name,
	timestamp: undefined
});

beforeEach(() => {
	// The card opens on a first click only on /map, which these clicks assume.
	window.history.replaceState({}, '', '/map');
	document.body.innerHTML = '';
	followDevice.set(null);
	iconLayer_data.set([]);
	LiveData.set({ devices: {}, positions: {}, events: [] });
});

describe('LiveDeviceMarkers', () => {
	it('shows one marker per ref for one id on two servers, and a click follows its own ref', async () => {
		render(LiveDeviceMarkers, { map: map as never });
		iconLayer_data.set([entry('trc', 'Traccar one', 1), entry('osm', 'Phone one', 2)]);
		await tick();
		const markers = [...document.querySelectorAll<HTMLElement>('.ldm')];
		expect(markers.map((m) => m.textContent)).toEqual(expect.arrayContaining(['Traccar one', 'Phone one'].map((n) => expect.stringContaining(n))));
		expect(markers).toHaveLength(2);
		markers.find((m) => m.textContent?.includes('Phone one'))!.click();
		expect(get(followDevice)).toBe('osm:1');
		await tick();
		const classes = Object.fromEntries(
			markers.map((m) => [m.querySelector('.ldm-name')!.textContent, m.classList.contains('followed')])
		);
		expect(classes).toEqual({ 'Traccar one': false, 'Phone one': true });
		markers.find((m) => m.textContent?.includes('Phone one'))!.click();
		expect(get(followDevice)).toBeNull();
	});

	it('takes status and category from its own ref\'s live device', async () => {
		render(LiveDeviceMarkers, { map: map as never });
		iconLayer_data.set([entry('trc', 'A', 1), entry('osm', 'B', 2)]);
		LiveData.set({
			devices: { 'osm:1': { id: 1, serverId: 'osm', status: 'online', category: 'person' } },
			positions: {},
			events: []
		});
		await tick();
		const icon = (name: string) =>
			[...document.querySelectorAll<HTMLElement>('.ldm')]
				.find((m) => m.querySelector('.ldm-name')!.textContent === name)!
				.querySelector<HTMLElement>('.ldm-icon')!;
		expect(icon('B').textContent).toBe('person');
		expect(icon('A').textContent).toBe('location_on');
	});

	it('groups close markers of two servers under ref keys without joining bare ids', async () => {
		const zoomedOut = { ...map, getZoom: () => 5, project: ({ lng }: { lng: number }) => ({ x: lng, y: 0 }) };
		render(LiveDeviceMarkers, { map: zoomedOut as never });
		iconLayer_data.set([entry('trc', 'A', 1), entry('osm', 'B', 2)]);
		await tick();
		const group = document.querySelector('.ldm-group');
		expect(group?.textContent).toBe('2');
		expect(group?.getAttribute('title')).toBe('B\nA');
		expect(
			[...document.querySelectorAll<HTMLElement>('.ldm:not(.ldm-group)')].map((m) => m.style.display)
		).toEqual(['none', 'none']);
	});
});
