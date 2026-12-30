import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/svelte';
import { get } from 'svelte/store';

import PlacesMap from '$lib/components/pulse/widgets/PlacesMap.svelte';
import type { PulseWidgetCtx } from '$lib/components/pulse/types';
import { placeSheet } from '$lib/stores/places';
import { createKalaMap } from '$lib/utils/mapInit';

vi.mock('$lib/utils/mapInit', () => ({ createKalaMap: vi.fn() }));
vi.mock('$lib/utils/placeSuggest', () => ({
	suggestNames: async () => [],
	orderNames: (names: unknown[]) => names
}));

const H = 3_600_000;
const DAY = 24 * H;
/** Yesterday's midnight, UTC: both fixture days lie inside every range. */
const Y = Math.floor(Date.now() / DAY) * DAY - DAY;

// Invented places, kilometres apart.
const PLACES = [
	{ id: 1, name: 'Home', icon: 'home', lat: 47, lon: 8, radiusM: 100 },
	{ id: 2, name: 'Depot', icon: 'work', lat: 47, lon: 8.1, radiusM: 100 }
];
const STAYS = [
	[8, 47, Y - 6 * H, Y + 7 * H, 13 * 3600, null, Y + 7 * H],
	[8.1, 47, Y + 8 * H, Y + 16 * H, 8 * 3600, Y + 7 * H, Y + 16 * H]
];
const DRIVE = {
	startedAt: Y + 7 * H,
	endedAt: Y + 8 * H,
	startLat: 47,
	startLon: 8,
	endLat: 47,
	endLon: 8.1
};

let drives: unknown[] = [DRIVE];
let stays: unknown[] = STAYS;
let named: unknown[] = PLACES;
const asked: string[] = [];
vi.stubGlobal(
	'fetch',
	vi.fn(async (url: string) => {
		asked.push(url);
		const body = url.startsWith('/api/places/stays')
			? { stays }
			: url.startsWith('/api/places/dismissed')
				? { dismissed: [] }
				: url.startsWith('/api/places')
					? { places: named }
					: url.startsWith('/api/drives')
						? { drives }
						: url.startsWith('/api/pulse/places')
							? { newCells: [], newPrev: 0, totalEver: 10 }
							: { positions: [{ ts: Y + 7.5 * H, lat: 47, lng: 8.05 }], metadata: {} };
		return { ok: true, json: async () => body };
	})
);
class Observer {
	observe() {}
	unobserve() {}
	disconnect() {}
}
/** The map is built once its element comes near the view. */
class Near extends Observer {
	constructor(private seen: (entries: { isIntersecting: boolean }[]) => void) {
		super();
	}
	observe = () => this.seen([{ isIntersecting: true }]);
}
vi.stubGlobal('IntersectionObserver', Near);
vi.stubGlobal('ResizeObserver', Observer);

/** As much of a MapLibre map as the card and its layers use. */
function fakeMap() {
	const gesture = { enable: vi.fn(), disable: vi.fn() };
	const data = new Map<string, GeoJSON.FeatureCollection>();
	return {
		data,
		// The style "loads" on the next microtask.
		on: (ev: string, a: () => void) => {
			if (ev === 'load') queueMicrotask(a);
		},
		addSource: vi.fn(),
		addImage: vi.fn(),
		addLayer: vi.fn(),
		getSource: (id: string) => ({
			setData: (d: GeoJSON.FeatureCollection) => data.set(id, d)
		}),
		getStyle: () => ({ layers: [] }),
		getContainer: () => document.body,
		setPaintProperty: vi.fn(),
		setLayoutProperty: vi.fn(),
		project: ([lon, lat]: [number, number]) => ({
			x: (lon - 8) * 100 + 500,
			y: (47 - lat) * 100 + 200
		}),
		unproject: () => ({ lng: 8, lat: 47 }),
		resize: vi.fn(),
		remove: vi.fn(),
		scrollZoom: gesture,
		dragPan: gesture,
		touchZoomRotate: gesture,
		fitBounds: vi.fn()
	};
}
let map = fakeMap();
vi.mocked(createKalaMap).mockImplementation(() => map as never);
window.matchMedia ??= (() => ({
	matches: false,
	addEventListener: () => {},
	removeEventListener: () => {}
})) as never;

afterEach(() => {
	cleanup();
	drives = [DRIVE];
	stays = STAYS;
	named = PLACES;
	map = fakeMap();
	vi.mocked(createKalaMap).mockClear();
	asked.length = 0;
	placeSheet.set(null);
});

const ctx = { device: { key: 's:1', name: 'x' }, tz: 'UTC', range: 7 } as PulseWidgetCtx;

async function card() {
	const view = render(PlacesMap, { ctx });
	await screen.findAllByRole('button', { name: /, Depot, 08:00 to 16:00$/ });
	await waitFor(() => expect(view.container.textContent).not.toContain('Loading'));
	return view;
}
const dayButtons = (c: Element) => [...c.querySelectorAll<HTMLButtonElement>('button.label')];

describe('the Places card', () => {
	it('has a line per day, and names each day and stay by date, place, from and to', async () => {
		const { container } = await card();
		const days = dayButtons(container);
		expect(days).toHaveLength(7);
		expect(days[0].getAttribute('aria-label')).toMatch(/no stay recorded$/);
		// Newest at the bottom: yesterday is the line before today's.
		expect(days[5].getAttribute('aria-label')).toMatch(
			/^\w{3} \d+ \w+: Home, 00:00 to 07:00; Depot, 08:00 to 16:00$/
		);
		expect(screen.getByRole('button', { name: /^\w{3} \d+ \w+, Home, 18:00 to 24:00$/ }));
		expect(screen.getByRole('button', { name: 'Home, 13 hours, 1 visits' }));
		await waitFor(() => expect(container.querySelector('.drive')).not.toBeNull());
		const track = asked.filter((u) => u.startsWith('/api/trip-replay/'));
		expect(track).toHaveLength(1);
		expect(track[0]).toContain('zoom=12');
		expect(track[0]).toContain('bbox=-180%2C-90%2C180%2C90');
		expect(container.querySelector('.map')).not.toBeNull();
	});

	it('presses a day, releases it again, also by Escape', async () => {
		const { container } = await card();
		const day = dayButtons(container)[5];
		await fireEvent.click(day);
		expect(day.getAttribute('aria-pressed')).toBe('true');
		expect(container.querySelectorAll('.day.off')).toHaveLength(6);
		await fireEvent.click(day);
		expect(container.querySelectorAll('.day.off')).toHaveLength(0);
		await fireEvent.click(container.querySelectorAll('.bar')[5]);
		expect(day.getAttribute('aria-pressed')).toBe('true');
		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(day.getAttribute('aria-pressed')).toBe('false');
	});

	it('presses a place by its block: the others fade and it can be edited', async () => {
		const { container } = await card();
		expect(screen.queryByText('Edit place')).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: /, Depot, 08:00 to 16:00$/ }));
		const faded = [...container.querySelectorAll('.stay.faded')];
		expect(faded.length).toBeGreaterThan(0);
		expect(faded.every((e) => e.getAttribute('aria-label')!.includes('Home'))).toBe(true);
		// A block is a place, not its day.
		expect(container.querySelectorAll('.day.off')).toHaveLength(0);
		await fireEvent.click(screen.getByText('Edit place'));
		expect(get(placeSheet)?.place?.id).toBe(2);
	});

	it('shows the week and no map for a range without a drive', async () => {
		drives = [];
		const { container } = await card();
		expect(container.querySelector('.map')).toBeNull();
		expect(dayButtons(container)).toHaveLength(7);
		expect(asked.some((u) => u.startsWith('/api/trip-replay/'))).toBe(false);
	});

	it('frames what is shown once per load and again for a pressed day', async () => {
		const view = await card();
		await waitFor(() => expect(map.fitBounds).toHaveBeenCalledTimes(1));
		const [[[w], [e]]] = map.fitBounds.mock.calls[0];
		expect([w, e]).toEqual([8, 8.1]);
		// The page re-creates ctx on every live fix: same device, zone and range.
		const reads = asked.length;
		await view.rerender({ ctx: { ...ctx } });
		expect(asked).toHaveLength(reads);
		// A pressed place does not move the camera.
		await fireEvent.click(screen.getByRole('button', { name: /, Depot, 08:00 to 16:00$/ }));
		expect(map.fitBounds).toHaveBeenCalledTimes(1);
		await fireEvent.click(dayButtons(view.container)[0]);
		// The empty day has nothing to frame, and the map shows nothing of the others.
		expect(map.data.get('pm-places')!.features).toHaveLength(0);
		await fireEvent.click(dayButtons(view.container)[5]);
		await waitFor(() => expect(map.fitBounds).toHaveBeenCalledTimes(2));
		expect(map.data.get('pm-roads')!.features.length).toBeGreaterThan(0);
	});

	it('keeps the same map while another range loads', async () => {
		const view = await card();
		await waitFor(() => expect(map.fitBounds).toHaveBeenCalledTimes(1));
		const el = view.container.querySelector('.map');
		await view.rerender({ ctx: { ...ctx, range: 14 } });
		expect(view.container.querySelector('.map')).toBe(el);
		await waitFor(() => expect(map.fitBounds).toHaveBeenCalledTimes(2));
		expect(view.container.querySelector('.week')!.classList).toContain('low');
		expect(createKalaMap).toHaveBeenCalledTimes(1);
	});

	it('offers a guessed name in italics and fills the sheet with it', async () => {
		named = [];
		// Three nights at one spot make it Home.
		stays = [3, 2, 1].map((n) => {
			const from = Y - n * DAY + 20 * H;
			return [8, 47, from, from + 10 * H, 36_000, null, from + 10 * H];
		});
		drives = [];
		render(PlacesMap, { ctx });
		const row = await screen.findByRole('button', { name: /^Home, 30 hours, 3 visits$/ });
		expect(row.classList.contains('guess')).toBe(true);
		await fireEvent.click(row);
		await fireEvent.click(screen.getByText('Edit place'));
		expect(get(placeSheet)?.draft).toMatchObject({ name: 'Home', icon: 'home' });
	});

	it('says that there are no places while the device has stayed nowhere', async () => {
		stays = [];
		drives = [];
		render(PlacesMap, { ctx });
		await screen.findByText('No places yet. They appear once the device has stayed somewhere.');
	});
});
