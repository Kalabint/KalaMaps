import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { flushSync } from 'svelte';
import type * as maplibregl from 'maplibre-gl';
import {
	afterSpotClick,
	revealSummary,
	watchPassesEntry
} from '$lib/components/passes/passesFold';
import { PassesController } from '$lib/components/passes/passes.svelte';
import { selectedDevices } from '$lib/stores/devices';
import { setMapMode } from '$lib/stores/ui';

const one = { serverId: 'trc', deviceId: 1 };
const two = { serverId: 'osm', deviceId: 2 };

beforeEach(() => {
	selectedDevices.clear();
	setMapMode(null);
});

describe('Passes device list on entry', () => {
	let stop: () => void;
	const setOpen = vi.fn();
	beforeEach(() => {
		setOpen.mockClear();
		stop = watchPassesEntry(setOpen);
	});
	afterEach(() => stop());

	it('folds when a device is selected, read when the tool turns on', () => {
		// Selected after the watch began, as MapWorkspace's seed is.
		selectedDevices.setAll([one]);
		expect(setOpen).not.toHaveBeenCalled();
		setMapMode('passes');
		expect(setOpen.mock.calls).toEqual([[false]]);
	});

	it('opens when none is selected', () => {
		setMapMode('passes');
		expect(setOpen.mock.calls).toEqual([[true]]);
	});

	it('leaves the list alone while devices are ticked', () => {
		setMapMode('passes');
		setOpen.mockClear();
		selectedDevices.toggle(one);
		selectedDevices.toggle(two);
		setMapMode('passes');
		expect(setOpen).not.toHaveBeenCalled();
	});

	it('decides again the next time the tool turns on', () => {
		setMapMode('passes');
		setMapMode(null);
		selectedDevices.setAll([one]);
		setMapMode('passes');
		expect(setOpen.mock.calls).toEqual([[true], [false]]);
	});
});

describe('Passes on a spot click', () => {
	/** The panel with its result count scrolled out above the view. */
	function panel() {
		document.body.innerHTML = '<div class="tab-panel"><div class="passes"><p class="sum">';
		const scroller = document.querySelector<HTMLElement>('.tab-panel')!;
		scroller.getBoundingClientRect = () => ({ top: 100, bottom: 400 }) as DOMRect;
		document.querySelector('.sum')!.getBoundingClientRect = () =>
			({ top: -100, bottom: -80 }) as DOMRect;
		scroller.scrollTop = 500;
		return scroller;
	}
	afterEach(() => (document.body.innerHTML = ''));

	it('folds the list and scrolls to the result count', async () => {
		selectedDevices.setAll([one]);
		const scroller = panel();
		const fold = vi.fn();
		await afterSpotClick(fold);
		expect(fold).toHaveBeenCalledTimes(1);
		expect(scroller.scrollTop).toBe(300);
	});

	it('neither folds nor scrolls with no device selected', async () => {
		const scroller = panel();
		const fold = vi.fn();
		await afterSpotClick(fold);
		expect(fold).not.toHaveBeenCalled();
		expect(scroller.scrollTop).toBe(500);
	});
});

describe('PassesController onspot', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('reports each spot click once, and no re-search', () => {
		const fetch = vi.fn(() => new Promise<Response>(() => {}));
		vi.stubGlobal('fetch', fetch);
		selectedDevices.setAll([one]);
		const onspot = vi.fn();
		const ctrl = new PassesController({
			layerConfig: [],
			devices: [],
			viewport: () => null,
			onspot
		});
		const handlers: Record<string, (e: unknown) => void> = {};
		const map = {
			on: (type: string, fn: (e: unknown) => void) => (handlers[type] = fn),
			off: () => {},
			unproject: () => ({ lng: 0, lat: 0 })
		};
		const detach = ctrl.attach(map as unknown as maplibregl.Map, true);
		const click = () =>
			handlers.click({ point: { x: 0, y: 0 }, lngLat: { lng: 8, lat: 47 }, target: map });

		click();
		flushSync();
		expect(onspot).toHaveBeenCalledTimes(1);

		ctrl.radius = 40;
		flushSync();
		ctrl.setRange(new Date(0), new Date(1000));
		flushSync();
		expect(fetch).toHaveBeenCalledTimes(3);
		expect(onspot).toHaveBeenCalledTimes(1);

		click();
		flushSync();
		expect(onspot).toHaveBeenCalledTimes(2);

		detach();
		ctrl.destroy();
	});
});

describe('revealSummary', () => {
	/** A summary `top` px down a 300 px scroller whose last 56 px lie under the menu. */
	function panel(top: number) {
		const scroller = document.createElement('div');
		scroller.className = 'tab-panel';
		scroller.style.paddingBottom = '56px';
		const summary = scroller.appendChild(document.createElement('div'));
		scroller.getBoundingClientRect = () => ({ top: 100, bottom: 400 }) as DOMRect;
		summary.getBoundingClientRect = () => ({ top: 100 + top, bottom: 120 + top }) as DOMRect;
		scroller.scrollTop = 500;
		revealSummary(summary);
		return scroller.scrollTop;
	}

	it('leaves a summary in view where it is', () => {
		expect(panel(80)).toBe(500);
	});

	it('brings one above, below or under the menu to the top', () => {
		expect(panel(-200)).toBe(300);
		expect(panel(600)).toBe(1100);
		expect(panel(250)).toBe(750);
	});
});
