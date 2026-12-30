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

describe('LiveDeviceMarkers and the followed device', () => {
	const at = () =>
		(document.querySelector('.ldm') as HTMLElement & { at: () => [number, number] }).at();
	const point = (lng: number) => ({ key: 'osm:1', lat: 0, lng, ts: 0, passedTs: 0, ahead: [] });

	it('stands where the camera looks, not at the newest fix, and goes there once released', async () => {
		render(LiveDeviceMarkers, { map: map as never });
		iconLayer_data.set([entry('osm', 'Phone one', 1)]);
		await tick();
		followPoint.set(point(0.5));
		expect(at()).toEqual([0.5, 0]);
		// A newer fix does not pull it ahead.
		iconLayer_data.set([entry('osm', 'Phone one', 2)]);
		await tick();
		expect(at()).toEqual([0.5, 0]);
		// Tens of kilometres: too far to glide, so out here and in there.
		followPoint.set(null);
		expect(at()).toEqual([0.5, 0]);
		await vi.waitFor(() => expect(at()).toEqual([2, 0]));
	});

	it('glides over a short way once released', async () => {
		const frames: ((now: number) => void)[] = [];
		vi.stubGlobal('requestAnimationFrame', (fn: (now: number) => void) => frames.push(fn));
		render(LiveDeviceMarkers, { map: map as never });
		iconLayer_data.set([entry('osm', 'Phone one', 0.001)]);
		await tick();
		followPoint.set(point(0));
		frames.length = 0;
		followPoint.set(null);
		expect(at()).toEqual([0, 0]);
		const start = performance.now();
		frames.shift()!(start + 300);
		expect(at()[0]).toBeGreaterThan(0.0003);
		expect(at()[0]).toBeLessThan(0.0007);
		frames.shift()!(start + 700);
		expect(at()).toEqual([0.001, 0]);
		vi.unstubAllGlobals();
	});
});

describe('LiveDeviceMarkers, a device that is not followed', () => {
	let now = 0;
	let frames: ((now: number) => void)[] = [];
	beforeEach(() => {
		now = 1000;
		frames = [];
		vi.stubGlobal('requestAnimationFrame', (fn: (now: number) => void) => frames.push(fn));
		vi.spyOn(performance, 'now').mockImplementation(() => now);
	});
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	/** 10 000 px per degree: 0.001 degrees are 111 m and 10 px. */
	const update = async (fix: number, ...xs: number[]) => {
		iconLayer_data.set(
			xs.map((x, i) => ({ ...entry(`s${i}`, `D${i}`, x), timestamp: String(fix) }))
		);
		await tick();
	};
	const at = (name = 'D0') =>
		[...document.querySelectorAll<HTMLElement & { at: () => [number, number] }>('.ldm')]
			.find((m) => m.querySelector('.ldm-name')?.textContent === name)!
			.at()[0];
	const frame = (t: number) => {
		now = t;
		for (const fn of frames.splice(0)) fn(t);
	};
	/** Two updates `ms` apart, the second `x` on. */
	const moved = async (x: number, ms: number, m: object = movable(10_000, 18)) => {
		render(LiveDeviceMarkers, { map: m as never });
		await update(1, 0);
		now += ms;
		await update(2, x);
	};

	it('glides to its next fix over the time since its last one', async () => {
		await moved(0.002, 2000);
		expect(at()).toBe(0);
		frame(4000);
		expect(at()).toBeCloseTo(0.001);
		frame(5000);
		expect(at()).toBe(0.002);
		expect(frames).toHaveLength(0);
	});

	it('writes nothing in a frame that leaves it on its pixel', async () => {
		// One pixel in all.
		await moved(0.0001, 2000);
		const set = vi.spyOn(maplibregl.Marker.prototype, 'setLngLat');
		frame(3100);
		frame(3200);
		expect(set).not.toHaveBeenCalled();
		frame(4100);
		expect(set).toHaveBeenCalledOnce();
	});

	it('goes on from where it is drawn when the next fix comes early', async () => {
		await moved(0.002, 2000);
		frame(4000);
		now = 4000;
		await update(3, 0.004);
		expect(at()).toBeCloseTo(0.001);
		frame(4500);
		expect(at()).toBeCloseTo(0.001 + 0.003 / 2);
	});

	it('takes a moment over the way of a silence, not the silence', async () => {
		await moved(0.002, 60_000);
		expect(at()).toBe(0);
		frame(61_300);
		expect(at()).toBeCloseTo(0.001);
		frame(61_600);
		expect(at()).toBe(0.002);
	});

	it('fades out over a long way and in again at the new place', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		await moved(0.01, 2000);
		const dot = document.querySelector<HTMLElement>('.ldm-dot')!;
		expect(at()).toBe(0);
		expect(dot.style.opacity).toBe('0');
		vi.advanceTimersByTime(FADE.ms);
		expect(at()).toBe(0.01);
		expect(dot.style.opacity).toBe('');
		vi.useRealTimers();
	});

	it('is set at once over a long way out of view', async () => {
		const m = movable(10_000, 18);
		m.panTo(-50_000);
		await moved(0.01, 2000, m);
		m.panTo(0);
		frame(9000);
		expect(at()).toBe(0.01);
	});

	it('is not thrown to the follow point by a tap while on its way', async () => {
		await moved(0.002, 2000);
		frame(4000);
		const point = { key: 's0:1', lat: 0, lng: 0.002, ts: 0, passedTs: 0, ahead: [] };
		followPoint.set(point);
		expect(at()).toBeCloseTo(0.001);
		now = 4300;
		followPoint.set({ ...point });
		expect(at()).toBeCloseTo(0.0015);
		now = 4700;
		followPoint.set({ ...point });
		expect(at()).toBe(0.002);
	});

	it('is set at once where less motion is asked for', async () => {
		vi.stubGlobal('matchMedia', () => ({ matches: true }));
		await moved(0.002, 2000);
		expect(at()).toBe(0.002);
	});

	it('asks for no frames out of view', async () => {
		const m = movable(10_000, 18);
		m.panTo(-50_000);
		await moved(0.002, 2000, m);
		expect(frames).toHaveLength(0);
	});

	it('moves many devices 15 times a second, not in every frame', async () => {
		render(LiveDeviceMarkers, { map: movable(10_000, 18) as never });
		const all = (x: number) => Array.from({ length: 60 }, (_, i) => i * 0.001 + x);
		await update(1, ...all(0));
		now += 2000;
		await update(2, ...all(0.002));
		frame(3500);
		const was = at();
		frame(3516);
		expect(at()).toBe(was);
		frame(3600);
		expect(at()).toBeGreaterThan(was);
	});

	it('takes its group along as it is drawn, not to the newest fix at once', async () => {
		render(LiveDeviceMarkers, { map: movable(10_000, 5) as never });
		const group = () =>
			document.querySelector<HTMLElement & { at: () => [number, number] }>('.ldm-group');
		await update(1, 0, 0.001);
		now += 2000;
		await update(2, 0, 0.0025);
		expect(group()!.at()[0]).toBeCloseTo(0.0005);
		frame(4000);
		expect(group()!.at()[0]).toBeCloseTo(0.000875);
		now += 2000;
		await update(3, 0, 0.012);
		frame(7000);
		expect(group()).toBeNull();
	});
});

describe('LiveDeviceMarkers, the others while one is followed', () => {
	const T0 = 1_700_000_000_000;
	let now = 0;
	let frames: ((now: number) => void)[] = [];
	beforeEach(() => {
		now = 0;
		frames = [];
		vi.stubGlobal('requestAnimationFrame', (fn: (now: number) => void) => frames.push(fn));
		vi.spyOn(performance, 'now').mockImplementation(() => now);
		vi.spyOn(Date, 'now').mockImplementation(() => T0 + now);
	});
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	/** A fix at `s` seconds, at `x` degrees. */
	const fix = (s: number, x: number, clock = 0) => ({
		fixTime: new Date(T0 + s * 1000 + clock).toISOString(),
		longitude: x,
		latitude: 0
	});
	/** The followed device `f` and the other `o`, each with the fixes of its update. */
	const update = async (...devices: ReturnType<typeof fix>[][]) => {
		iconLayer_data.set(
			devices.map((fixes, i) => {
				const last = fixes[fixes.length - 1];
				const name = i ? 'o' : 'f';
				return { ...entry(name, name, last.longitude), timestamp: last.fixTime, fixes };
			})
		);
		await tick();
	};
	const at = (name = 'o') =>
		[...document.querySelectorAll<HTMLElement & { at: () => [number, number] }>('.ldm')]
			.find((m) => m.querySelector('.ldm-name')?.textContent === name)!
			.at()[0];
	/** The follow's frame at local time `t`, showing fix time `s`. */
	const follow = (t: number, s: number) => {
		now = t;
		followPoint.set({ key: 'f:1', lat: 0, lng: 0, ts: T0 + s * 1000, passedTs: 0, ahead: [] });
	};
	const start = async (clock = 0) => {
		render(LiveDeviceMarkers, { map: movable(10_000, 18) as never });
		await update([fix(-2, 0)], [fix(-2, 0, clock)]);
		now = 1000;
		followDevice.set('f:1');
		await update([fix(1, 0.001)], [-1, 0, 1].map((s) => fix(s, 0.001 + s * 0.0005, clock)));
		// The glide of that update.
		now = 2000;
		for (const frame of frames.splice(0)) frame(now);
	};

	it('shows them at the fix time the followed one is at, without a jump there', async () => {
		await start();
		expect(at()).toBe(0.0015);
		follow(2000, 0);
		expect(at()).toBe(0.0015);
		follow(2300, 0);
		expect(at()).toBeCloseTo(0.00125);
		follow(2600, 0);
		expect(at()).toBeCloseTo(0.001);
		follow(2700, 0.5);
		expect(at()).toBeCloseTo(0.00125);
	});

	it('stands at the newest fix of a slower one, and goes on without a jump', async () => {
		await start();
		follow(2000, 3);
		follow(3000, 3);
		expect(at()).toBe(0.0015);
		// Two seconds since its last update.
		now = 3000;
		await update([fix(1, 0.001)], [fix(5, 0.0035)]);
		expect(at()).toBe(0.0015);
		follow(4000, 3);
		expect(at()).toBeCloseTo(0.002);
		follow(5000, 3);
		expect(at()).toBeCloseTo(0.0025);
	});

	it('leaves one with a clock of its own at its newest fix', async () => {
		await start(3_600_000);
		follow(2000, 0);
		follow(2600, 0);
		expect(at()).toBe(0.0015);
	});

	it('goes back to the newest fix in a glide when the follow ends', async () => {
		await start();
		follow(2000, 0);
		follow(2600, 0);
		followDevice.set(null);
		followPoint.set(null);
		expect(at()).toBeCloseTo(0.001);
		for (const frame of frames.splice(0)) frame(2900);
		expect(at()).toBeCloseTo(0.00125);
		for (const frame of frames.splice(0)) frame(3300);
		expect(at()).toBe(0.0015);
	});

	it('writes nothing while the moment leaves it on its pixel', async () => {
		await start();
		follow(2000, 0);
		follow(2600, 0);
		const set = vi.spyOn(maplibregl.Marker.prototype, 'setLngLat');
		follow(2620, 0.01);
		// The followed one's own marker is written in every frame.
		expect(set).toHaveBeenCalledOnce();
	});
});
