import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';

// maplibre-gl needs WebGL; the markers only use Marker/LngLatBounds, so a stand-in.
vi.mock('maplibre-gl', () => {
	class Marker {
		el: HTMLElement;
		ll: [number, number] | undefined;
		constructor(o: { element: HTMLElement }) {
			this.el = o.element;
		}
		setLngLat(ll: [number, number]) {
			this.ll = ll;
			return this;
		}
		getLngLat() {
			return this.ll && { lng: this.ll[0], lat: this.ll[1] };
		}
		addTo() {
			(this.el as HTMLElement & { at: () => unknown }).at = () => this.ll;
			document.body.append(this.el);
			return this;
		}
		remove() {
			this.el.remove();
		}
	}
	class LngLatBounds {
		all: [number, number][] = [];
		extend(ll: [number, number]) {
			this.all.push(ll);
		}
		isEmpty() {
			return !this.all.length;
		}
		toArray() {
			const [x, y] = [0, 1].map((i) => this.all.map((ll) => ll[i]));
			return [
				[Math.min(...x), Math.min(...y)],
				[Math.max(...x), Math.max(...y)]
			];
		}
	}
	return { Marker, LngLatBounds };
});

import * as maplibregl from 'maplibre-gl';
import LiveDeviceMarkers from '$lib/components/map/LiveDeviceMarkers.svelte';
import {
	followDevice,
	followPoint,
	iconLayer_data,
	LiveData,
	deviceData,
	type IconEntry
} from '$lib/stores/shared';
import { FADE } from '$lib/utils/fade';
import { dropMotion, motionOf } from '$lib/utils/follow/liveMotion';

const map = {
	project: ([lng]: [number, number]) => ({ x: lng * 1000, y: 0 }),
	getZoom: () => 18,
	getCenter: () => ({ lng: 0, lat: 0 }),
	getContainer: () => ({ clientWidth: 3000, clientHeight: 600 }),
	on() {},
	off() {},
	doubleClickZoom: { enable: vi.fn(), disable: vi.fn() }
};
/** `map` over other ground: x is where longitude 0 stands on screen, px. */
function movable(pxPerDegree: number, zoom: number) {
	const moved = new Set<() => void>();
	let x0 = 0;
	return {
		...map,
		project: ([lng]: [number, number]) => ({ x: x0 + lng * pxPerDegree, y: 0 }),
		getZoom: () => zoom,
		on: (type: string, fn: () => void) => type === 'move' && moved.add(fn),
		off: (_: string, fn: () => void) => moved.delete(fn),
		panTo(x: number) {
			x0 = x;
			for (const fn of moved) fn();
		}
	};
}
const names = () =>
	[...document.querySelectorAll<HTMLElement>('.ldm:not(.ldm-group)')].map(
		(m) => m.querySelector('.ldm-name')!.textContent
	);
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
	// Every test meets its devices anew.
	for (const key of ['trc:1', 'osm:1', 'osm2:1', 's0:1', 's1:1']) dropMotion(key);
	// The card opens on a first click only on /map, which these clicks assume.
	window.history.replaceState({}, '', '/map');
	document.body.innerHTML = '';
	followDevice.set(null);
	followPoint.set(null);
	iconLayer_data.set([]);
	LiveData.set({ devices: {}, positions: {}, events: [] });
	deviceData.set({});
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

	it('takes name and category from the device list under its own ref, not from a frame', async () => {
		render(LiveDeviceMarkers, { map: map as never });
		iconLayer_data.set([entry('trc', 'A', 1), entry('osm', 'B', 2)]);
		LiveData.set({
			devices: { 'osm:1': { id: 1, serverId: 'osm', status: 'online', name: 'Frame name' } },
			positions: {},
			events: []
		});
		deviceData.set({ 'osm:1': { id: 1, name: 'B', category: 'person' } });
		await tick();
		const icon = (name: string) =>
			[...document.querySelectorAll<HTMLElement>('.ldm')]
				.find((m) => m.querySelector('.ldm-name')!.textContent === name)!
				.querySelector<HTMLElement>('.ldm-icon')!;
		expect(icon('B').textContent).toBe('person');
		expect(icon('A').textContent).toBe('location_on');
	});

	it('groups close markers of two servers under ref keys without joining bare ids', async () => {
		const zoomedOut = movable(1, 5);
		render(LiveDeviceMarkers, { map: zoomedOut as never });
		iconLayer_data.set([entry('trc', 'A', 1), entry('osm', 'B', 2)]);
		await tick();
		const group = document.querySelector('.ldm-group');
		expect(group?.textContent).toBe('2');
		expect(group?.getAttribute('title')).toBe('B\nA');
		// MapLibre names a marker without a label of its own "Map marker".
		expect(group?.getAttribute('aria-label')).toBe('B\nA');
		expect(group?.getAttribute('role')).toBe('button');
		expect(names()).toEqual([]);
	});

	it('keeps only what is in view on the map, and brings the rest in on a pan', async () => {
		const m = movable(1000, 18);
		render(LiveDeviceMarkers, { map: m as never });
		iconLayer_data.set([entry('trc', 'near', 1), entry('osm', 'far', 20)]);
		await tick();
		expect(names()).toEqual(['near']);
		m.panTo(-19000);
		await vi.waitFor(() => expect(names()).toEqual(['far']));
		m.panTo(0);
		await vi.waitFor(() => expect(names()).toEqual(['near']));
	});

	it('keeps a device whose name still reaches into the view', async () => {
		const m = movable(1000, 18);
		render(LiveDeviceMarkers, { map: m as never });
		iconLayer_data.set([entry('trc', 'edge', -0.1), entry('osm', 'gone', -0.2)]);
		await tick();
		expect(names()).toEqual(['edge']);
	});

	it('places no group outside the view', async () => {
		const m = movable(1, 5);
		render(LiveDeviceMarkers, { map: m as never });
		iconLayer_data.set([entry('trc', 'A', 1), entry('osm', 'B', 2)]);
		await tick();
		expect(document.querySelectorAll('.ldm-group')).toHaveLength(1);
		m.panTo(-5000);
		await vi.waitFor(() => expect(document.querySelectorAll('.ldm')).toHaveLength(0));
	});

	it('shows a device in the world copy that is in view', async () => {
		const m = { ...movable(1000, 18), getCenter: () => ({ lng: 361, lat: 0 }) };
		m.panTo(-360000);
		render(LiveDeviceMarkers, { map: m as never });
		iconLayer_data.set([entry('trc', 'A', 1)]);
		await tick();
		expect(names()).toEqual(['A']);
	});

	it('zooms to the devices of a group, which are not on the map', async () => {
		const fitBounds = vi.fn();
		render(LiveDeviceMarkers, { map: movable(1, 5) as never, viewport: { fitBounds } as never });
		iconLayer_data.set([entry('trc', 'A', 1), entry('osm', 'B', 2)]);
		await tick();
		document.querySelector<HTMLElement>('.ldm-group')!.click();
		expect(fitBounds.mock.calls[0][0]).toEqual([
			[1, 0],
			[2, 0]
		]);
	});

	it('ends the follow on a tap on a group, before the camera is asked for the group', async () => {
		const fitBounds = vi.fn();
		render(LiveDeviceMarkers, { map: movable(1, 5) as never, viewport: { fitBounds } as never });
		iconLayer_data.set([entry('trc', 'A', 1), entry('osm', 'B', 2), entry('osm2', 'C', 500)]);
		followDevice.set('osm2:1');
		await tick();
		const asked: (string | null)[] = [];
		const stop = followDevice.subscribe((v) => asked.push(v));
		fitBounds.mockImplementation(() => void asked.push('fit'));
		document.querySelector<HTMLElement>('.ldm-group')!.click();
		stop();
		expect(asked).toEqual(['osm2:1', null, 'fit']);
		expect(fitBounds).toHaveBeenCalledOnce();
	});

	it('takes a removed device off the map', async () => {
		render(LiveDeviceMarkers, { map: map as never });
		iconLayer_data.set([entry('trc', 'A', 1), entry('osm', 'B', 2)]);
		await tick();
		iconLayer_data.set([entry('osm', 'B', 2)]);
		await tick();
		expect(names()).toEqual(['B']);
	});

	it('changes nothing on the page when an update brings nothing new', async () => {
		render(LiveDeviceMarkers, { map: movable(100, 5) as never });
		const entries = () => [entry('trc', 'A', 1), entry('osm', 'B', 1.1), entry('osm2', 'C', 5)];
		iconLayer_data.set(entries());
		await tick();
		expect(document.querySelectorAll('.ldm')).toHaveLength(2);
		const changes: MutationRecord[] = [];
		const seen = new MutationObserver((list) => changes.push(...list));
		seen.observe(document.body, {
			subtree: true,
			childList: true,
			attributes: true,
			characterData: true
		});
		iconLayer_data.set(entries());
		await tick();
		changes.push(...seen.takeRecords());
		expect(changes).toEqual([]);
		iconLayer_data.set([...entries().slice(0, 2), entry('osm2', 'D', 5)]);
		await tick();
		changes.push(...seen.takeRecords());
		expect(changes.length).toBeGreaterThan(0);
		seen.disconnect();
	});

	it('lets a press through to the map, which pans, and keeps the tap', async () => {
		render(LiveDeviceMarkers, { map: map as never });
		iconLayer_data.set([entry('trc', 'A', 1)]);
		await tick();
		const marker = document.querySelector<HTMLElement>('.ldm')!;
		const seen: string[] = [];
		const types = ['mousedown', 'touchstart', 'pointerdown', 'click', 'dblclick'];
		const hear = (ev: Event) => seen.push(ev.type);
		for (const t of types) document.body.addEventListener(t, hear);
		for (const t of types) marker.dispatchEvent(new MouseEvent(t, { bubbles: true }));
		for (const t of types) document.body.removeEventListener(t, hear);
		expect(seen).toEqual(['mousedown', 'touchstart', 'pointerdown']);
		expect(get(followDevice)).toBe('trc:1');
	});

	it('takes a mouse drag that starts on a marker for no tap', async () => {
		render(LiveDeviceMarkers, { map: map as never });
		iconLayer_data.set([entry('trc', 'A', 1)]);
		await tick();
		const marker = document.querySelector<HTMLElement>('.ldm')!;
		const mouse = (type: string, clientX: number) =>
			marker.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX }));
		mouse('mousedown', 10);
		mouse('click', 40);
		expect(get(followDevice)).toBeNull();
		mouse('mousedown', 40);
		mouse('click', 41);
		expect(get(followDevice)).toBe('trc:1');
	});

	it('keeps the touched marker on the map and double-tap zoom off until the finger lifts', async () => {
		const m = movable(1000, 18);
		render(LiveDeviceMarkers, { map: m as never });
		iconLayer_data.set([entry('trc', 'near', 1)]);
		await tick();
		const marker = document.querySelector<HTMLElement>('.ldm')!;
		m.doubleClickZoom.disable.mockClear();
		m.doubleClickZoom.enable.mockClear();
		marker.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }));
		expect(m.doubleClickZoom.disable).toHaveBeenCalled();
		m.panTo(-19000);
		await new Promise((r) => requestAnimationFrame(r));
		await new Promise((r) => requestAnimationFrame(r));
		expect(names()).toEqual(['near']);
		marker.dispatchEvent(new TouchEvent('touchend', { bubbles: true }));
		await vi.waitFor(() => expect(names()).toEqual([]));
		expect(m.doubleClickZoom.enable).toHaveBeenCalled();
	});
});

describe('LiveDeviceMarkers, where the devices are now', () => {
	const T0 = 1_700_000_000_000;
	let now = 0;
	let frames: (() => void)[] = [];
	beforeEach(() => {
		now = 0;
		frames = [];
		vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn));
		vi.spyOn(Date, 'now').mockImplementation(() => T0 + now);
	});
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	/** A fix at `s` seconds and `x` degrees east, heading there at 40 km/h per 0.0001. */
	const fix = (s: number, x: number, speed = 21.6) => ({
		fixTime: new Date(T0 + s * 1000).toISOString(),
		longitude: x,
		latitude: 0,
		course: 90,
		speed
	});
	/** An update of one device per list, at local second `s`. */
	const update = async (s: number, ...devices: ReturnType<typeof fix>[]) => {
		now = s * 1000;
		iconLayer_data.set(
			devices.map((f, i) => ({
				...entry(`s${i}`, `D${i}`, f.longitude),
				timestamp: f.fixTime,
				fixes: [f]
			}))
		);
		await tick();
	};
	const at = (name = 'D0') =>
		[...document.querySelectorAll<HTMLElement & { at: () => [number, number] }>('.ldm')]
			.find((m) => m.querySelector('.ldm-name')?.textContent === name)!
			.at()[0];
	/** Frames every 100 ms up to local second `s`. */
	const run = (s: number) => {
		while (now < s * 1000) {
			now += 100;
			for (const frame of frames.splice(0)) frame();
		}
	};
	// 40 km/h east is 0.0001 degrees a second.
	const STEP = 0.0001;
	const driven = (s: number) => fix(s, STEP * s);
	/** 1 000 000 px per degree unless the test brings its own ground. */
	const start = async (m: object = movable(1_000_000, 18)) => {
		render(LiveDeviceMarkers, { map: m as never });
		await update(0, driven(0));
		await update(1, driven(1));
		await update(2, driven(2));
	};

	it('runs a device on from its newest fix, to where it is now', async () => {
		await start();
		expect(at()).toBeCloseTo(2 * STEP, 6);
		run(2.8);
		expect(at()).toBeGreaterThan(2.6 * STEP);
		expect(at()).toBeLessThan(3 * STEP);
	});

	it('comes to rest and asks for no more frames', async () => {
		await start();
		run(20);
		expect(frames).toHaveLength(0);
		expect(at()).toBeGreaterThan(3 * STEP);
		expect(at()).toBeLessThan(4 * STEP);
	});

	it('writes nothing in a frame that leaves it on its pixel', async () => {
		await start(movable(100, 18));
		const set = vi.spyOn(maplibregl.Marker.prototype, 'setLngLat');
		run(3);
		expect(set).not.toHaveBeenCalled();
	});

	it('takes the followed one from the follow, and goes on from the same engine', async () => {
		await start();
		followDevice.set('s0:1');
		followPoint.set({ key: 's0:1', lat: 0, lng: 2.5 * STEP, ts: 0, passedTs: 0, ahead: [] });
		expect(at()).toBe(2.5 * STEP);
		await update(3, driven(3));
		run(3.5);
		expect(at()).toBe(2.5 * STEP);
		// The follow's frames step the device's engine; released, the marker does.
		const drawn = motionOf('s0:1').step(Date.now())!.sample.longitude;
		followDevice.set(null);
		followPoint.set(null);
		run(3.6);
		expect(at()).toBeGreaterThan(drawn);
		expect(at()).toBeLessThan(drawn + STEP);
	});

	it('fades out over a long way and in again at the new place', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		await start(movable(10_000, 18));
		await update(3, fix(3, 0.05));
		const dot = document.querySelector<HTMLElement>('.ldm-dot')!;
		expect(dot.style.opacity).toBe('0');
		expect(at()).toBeLessThan(3 * STEP);
		vi.advanceTimersByTime(FADE.ms);
		run(3.1);
		expect(at()).toBeGreaterThanOrEqual(0.05);
		expect(dot.style.opacity).toBe('');
		vi.useRealTimers();
	});

	it('stands at the newest fix where less motion is asked for', async () => {
		vi.stubGlobal('matchMedia', () => ({ matches: true }));
		await start();
		run(3);
		expect(at()).toBe(2 * STEP);
	});

	it('asks for no frames out of view', async () => {
		const m = movable(10_000, 18);
		m.panTo(-50_000);
		await start(m);
		expect(frames).toHaveLength(0);
	});

	it('moves many devices 15 times a second, not in every frame', async () => {
		render(LiveDeviceMarkers, { map: movable(100_000, 18) as never });
		const all = (s: number) =>
			Array.from({ length: 60 }, (_, i) => fix(s, i * 0.0001 + STEP * s));
		for (let s = 0; s <= 2; s++) await update(s, ...all(s));
		const places: number[] = [];
		for (let i = 0; i < 6; i++) {
			now += 20;
			for (const frame of frames.splice(0)) frame();
			places.push(at());
		}
		expect(new Set(places).size).toBeLessThan(4);
		expect(places.at(-1)).toBeGreaterThan(places[0]);
	});
});
