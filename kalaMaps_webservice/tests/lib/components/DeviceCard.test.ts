import { get } from 'svelte/store';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import type { Writable } from 'svelte/store';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));
// The Route analysis action follows statsAccess, which reads the layout data from $page.
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return { page: writable({ url: new URL('http://km.test/map'), data: {} }) };
});

import { page as pageStore } from '$app/stores';
import { shareTarget } from '$lib/share/open';
import DeviceCard from '$lib/components/map/DeviceCard.svelte';
import { LiveData, followDevice } from '$lib/stores/shared';
import { cardOpen } from '$lib/stores/cardDismissed';
import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';

const page = pageStore as unknown as Writable<{ url: URL; data: object }>;

const devices = [
	{ serverId: 'a1b2', id: 7, name: 'Kala phone' },
	{ serverId: 'osm', id: 7, name: 'OsmAnd phone' }
];
const prefs = { ...USER_PREFS_DEFAULTS, positionItems: 'speed,address' };

// A user selection: the follow, then the card (what a marker or list click does).
const pick = (key: string) => {
	followDevice.set(key);
	cardOpen.show();
};

beforeEach(() => {
	page.set({ url: new URL('http://km.test/map'), data: {} });
	followDevice.set(null);
	LiveData.set({
		devices: {},
		positions: {
			'a1b2:7': { id: 1, deviceId: 7, latitude: 46, longitude: 7, speed: 4, address: 'Bern' },
			'a1b2:8': { id: 2, deviceId: 8, latitude: 46, longitude: 7, speed: 0 },
			'osm:7': { id: 3, deviceId: 7, latitude: 47, longitude: 8, speed: 10, address: 'Zug' }
		},
		events: []
	});
});

/** Preference writes that are not answered before `stored()`: every tap comes before the read back. */
function heldWrites() {
	const sent: unknown[] = [];
	let stored!: () => void;
	const answer = new Promise<void>((r) => (stored = r));
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			if (url === '/api/user/prefs') {
				sent.push(JSON.parse(String(init?.body)));
				await answer;
			}
			return Response.json({ shares: [] });
		})
	);
	return { sent, stored };
}

describe('DeviceCard', () => {
	it('a standing device gets "Parked since" and its place', async () => {
		const fetchSpy = vi.fn(async (url: string) =>
			Response.json(
				url === '/api/places'
					? { places: [{ id: 1, name: 'Home', icon: 'home', lat: 46, lon: 7, radiusM: 100 }] }
					: { parked: { since: Date.now() - 3_600_000, lat: 46, lon: 7 } }
			)
		);
		vi.stubGlobal('fetch', fetchSpy);
		try {
			const { getByTestId } = render(DeviceCard, {
				devices,
				prefs: { ...prefs, positionItems: 'speed,parkedSince' }
			});
			pick('a1b2:7');
			const spot = () => document.querySelector('[data-action="Name this place"]');
			await vi.waitFor(() => expect(spot()).toBeEnabled());
			const card = getByTestId('device-card');
			expect(card.querySelector('[data-row=parkedSince] td')?.textContent).toContain('(1h ago)');
			await vi.waitFor(() =>
				expect(card.querySelector('.dc-head .dc-here')).toHaveAttribute('title', 'At Home')
			);
			// Moving off empties both, and takes no line away.
			LiveData.update((d) => ({
				...d,
				positions: { ...d.positions, 'a1b2:7': { ...d.positions['a1b2:7'], latitude: 46.01 } }
			}));
			await tick();
			expect(spot()).toBeDisabled();
			expect(spot()).toHaveAttribute('title', 'Name this place: once it is parked');
			expect(card.querySelector('[data-row=parkedSince] td')?.textContent).toBe('driving');
			expect(card.querySelector('.dc-here')).toBeNull();
			expect(fetchSpy.mock.calls.filter(([u]) => u.includes('/parked'))).toHaveLength(1);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('keeps its lines before the answer, and drops one that comes for the device before', async () => {
		const late: ((r: Response) => void)[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn((url: string) =>
				url.includes('/parked')
					? new Promise<Response>((r) => late.push(r))
					: Promise.resolve(Response.json({ places: [], shares: [] }))
			)
		);
		try {
			const { getByTestId } = render(DeviceCard, {
				devices,
				prefs: { ...prefs, positionItems: 'parkedSince,address' }
			});
			const lines = () =>
				[...getByTestId('device-card').querySelectorAll('tr, [data-action]')].map(
					(e) => e.getAttribute('data-row') ?? e.getAttribute('data-action')
				);
			const since = () =>
				getByTestId('device-card').querySelector('[data-row=parkedSince] td')?.textContent;
			pick('a1b2:8');
			await tick();
			const first = lines();
			expect(since()).toBe('');
			pick('osm:7');
			await tick();
			// Device 8's answer arrives under the other name.
			late[0](Response.json({ parked: { since: 1000, lat: 46, lon: 7 }, moving: false }));
			await new Promise((r) => setTimeout(r));
			await tick();
			expect(since()).toBe('');
			late[1](Response.json({ parked: { since: 1000, lat: 47, lon: 8 }, moving: false }));
			await vi.waitFor(() => expect(since()).toContain('1970'));
			expect(lines()).toEqual(first);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('reads the own shares with the map, not again for another device', async () => {
		const fetchSpy = vi.fn(async (_url: string) => Response.json({ shares: [] }));
		vi.stubGlobal('fetch', fetchSpy);
		const asked = () => fetchSpy.mock.calls.filter(([u]) => u === '/api/shares').length;
		try {
			render(DeviceCard, { devices, prefs });
			await tick();
			expect(asked()).toBe(1);
			pick('a1b2:7');
			await tick();
			expect(asked()).toBe(2);
			pick('osm:7');
			await tick();
			expect(asked()).toBe(2);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('the fix age counts up every second, like the route strip lag', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-12-22T15:00:30Z'));
			LiveData.update((d) => ({
				...d,
				positions: { ...d.positions, 'a1b2:7': { ...d.positions['a1b2:7'], fixTime: '2026-12-22T15:00:00.000Z' } }
			}));
			const { getByTestId } = render(DeviceCard, { devices, prefs: { ...prefs, positionItems: 'fixTime' } });
			pick('a1b2:7');
			await tick();
			const age = () => getByTestId('device-card').querySelector('[data-row=fixTime] td')?.textContent;
			expect(age()).toContain(':00 (30s ago)');
			await vi.advanceTimersByTimeAsync(5000);
			expect(age()).toContain(':00 (35s ago)');
		} finally {
			vi.useRealTimers();
		}
	});

	it('without satellites it asks once over several fixes and shows the older time', async () => {
		const satTs = Date.now() - 900_000;
		const fetchSpy = vi.fn(async (url: string) =>
			Response.json(url.includes('/last') ? { fix: { satTs } } : {})
		);
		vi.stubGlobal('fetch', fetchSpy);
		const asked = () => fetchSpy.mock.calls.filter(([u]) => u.includes('/last'));
		const fix = (sat: number) =>
			LiveData.update((d) => ({
				...d,
				positions: {
					...d.positions,
					'a1b2:7': {
						...d.positions['a1b2:7'],
						fixTime: new Date().toISOString(),
						attributes: { sat }
					}
				}
			}));
		try {
			fix(12);
			const { getByTestId } = render(DeviceCard, {
				devices,
				prefs: { ...prefs, positionItems: 'fixTime' }
			});
			pick('a1b2:7');
			await tick();
			expect(asked()).toHaveLength(0);
			const row = () => getByTestId('device-card').querySelector('[data-row=fixTime] td');
			fix(0);
			await vi.waitFor(() => expect(row()?.textContent).toContain('(15m ago)'));
			fix(0);
			fix(0);
			await tick();
			expect(asked().map(([u]) => u)).toEqual(['/api/devices/7/last?server=a1b2']);
			fix(12);
			await tick();
			expect(row()?.textContent).not.toContain('(15m ago)');
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('a follow set by code leaves the card closed', async () => {
		const { queryByTestId } = render(DeviceCard, { devices, prefs });
		followDevice.set('a1b2:7');
		await tick();
		expect(queryByTestId('device-card')).toBeNull();
	});

	it('opens on a followed device, with its name and rows, and follows live updates', async () => {
		const { queryByTestId, getByTestId } = render(DeviceCard, { devices, prefs });
		expect(queryByTestId('device-card')).toBeNull();
		pick('a1b2:7');
		await tick();
		const card = getByTestId('device-card');
		expect(card).toHaveTextContent('Kala phone');
		expect(card.querySelector('[data-row=speed] td')?.textContent).toBe('7.4 km/h');
		LiveData.update((d) => ({ ...d, positions: { ...d.positions, 'a1b2:7': { ...d.positions['a1b2:7'], speed: 20 } } }));
		await tick();
		expect(card.querySelector('[data-row=speed] td')?.textContent).toBe('37 km/h');
	});

	it('Stop following ends the follow and the card', async () => {
		const { queryByTestId, getByLabelText } = render(DeviceCard, { devices, prefs });
		pick('a1b2:7');
		await tick();
		await fireEvent.click(getByLabelText('Stop following'));
		expect(queryByTestId('device-card')).toBeNull();
		expect(get(followDevice)).toBeNull();
	});

	it('close hides the card only; the follow stays, and a new selection shows it again', async () => {
		const { queryByTestId, getByLabelText } = render(DeviceCard, { devices, prefs });
		pick('a1b2:7');
		await tick();
		await fireEvent.click(getByLabelText('Close the card'));
		expect(queryByTestId('device-card')).toBeNull();
		let v: string | null = null;
		followDevice.subscribe((x) => (v = x))();
		expect(v).toBe('a1b2:7');
		pick('a1b2:8');
		await tick();
		expect(queryByTestId('device-card')).toHaveTextContent('Device 8');
	});

	it('a double click on the header or body closes the card like the x; a later follow change shows it', async () => {
		const { queryByTestId, getByTestId } = render(DeviceCard, { devices, prefs });
		const follow = () => {
			let v: string | null = null;
			followDevice.subscribe((x) => (v = x))();
			return v;
		};
		pick('a1b2:7');
		await tick();
		await fireEvent.dblClick(getByTestId('device-card').querySelector('.dc-name')!);
		expect(queryByTestId('device-card')).toBeNull();
		expect(follow()).toBe('a1b2:7');
		pick('a1b2:8');
		await tick();
		await fireEvent.dblClick(getByTestId('device-card').querySelector('[data-row=speed] td')!);
		expect(queryByTestId('device-card')).toBeNull();
		expect(follow()).toBe('a1b2:8');
		pick('a1b2:7');
		await tick();
		expect(queryByTestId('device-card')).not.toBeNull();
	});

	it('a double click never reaches the map; on an action link it does not close the card', async () => {
		const { queryByTestId, getByTestId } = render(DeviceCard, { devices, prefs });
		pick('a1b2:7');
		await tick();
		let seen = 0;
		document.body.addEventListener('dblclick', () => seen++);
		await fireEvent.dblClick(getByTestId('device-card').querySelector('[data-action=Drives]')!);
		expect(queryByTestId('device-card')).not.toBeNull();
		await fireEvent.dblClick(getByTestId('device-card').querySelector('.dc-name')!);
		expect(queryByTestId('device-card')).toBeNull();
		expect(seen).toBe(0);
	});

	it('closes when the follow is cleared', async () => {
		const { queryByTestId } = render(DeviceCard, { devices, prefs });
		pick('a1b2:7');
		await tick();
		followDevice.set(null);
		await tick();
		expect(queryByTestId('device-card')).toBeNull();
	});

	it('says until when the device is shared, and a tap ends it', async () => {
		const end = Date.now() + 3_600_000;
		const fetches = vi.fn(async (url: string, init?: RequestInit) =>
			Response.json(
				init?.method === 'DELETE'
					? { done: 'ended' }
					: {
							shares: fetches.mock.calls.some((c) => c[1]?.method === 'DELETE')
								? []
								: [
										{ id: 'short', to: end - 1_800_000, url: 'https://x/tripshare/short' },
										{ id: 'x', to: end, url: 'https://x/tripshare/long' }
									].map((s) => ({ ...s, serverId: 'a1b2', deviceId: 7, live: true, over: false }))
						}
			)
		);
		vi.stubGlobal('fetch', fetches);
		const { getByTestId } = render(DeviceCard, { devices, prefs });
		pick('a1b2:7');
		await tick();
		const card = getByTestId('device-card');
		const stop = await vi.waitFor(() => {
			const b = card.querySelector('[data-share=stop]');
			expect(card.querySelector('[data-share=show]')).toHaveTextContent('Shared until');
			return b!;
		});
		// A tap on the text shows the link that ends last and ends nothing.
		await fireEvent.click(card.querySelector('[data-share=show]')!);
		expect(get(shareTarget)?.share?.url).toBe('https://x/tripshare/long');
		expect(fetches.mock.calls.some((c) => c[1]?.method === 'DELETE')).toBe(false);
		shareTarget.set(null);
		await fireEvent.click(stop);
		await vi.waitFor(() => expect(card.querySelector('[data-share=stop]')).toBeNull());
		expect(fetches).toHaveBeenCalledWith('/api/shares/x', { method: 'DELETE' });
		expect(fetches).toHaveBeenCalledWith('/api/shares/short', { method: 'DELETE' });
		vi.unstubAllGlobals();
	});

	it('offers the pages of the followed ref, and Device settings', async () => {
		const { getByTestId } = render(DeviceCard, { devices, prefs });
		pick('a1b2:7');
		await tick();
		const actions = [...getByTestId('device-card').querySelectorAll('[data-action]')];
		expect(actions.map((a) => a.getAttribute('data-action'))).toEqual([
			'Replay',
			'Drives',
			'Pulse',
			'Route analysis',
			'Device settings',
			'Name this place'
		]);
		expect(actions.map((a) => a.getAttribute('href'))).toEqual([
			'/trip-replay?device=a1b2%3A7',
			'/insights/drives?device=a1b2%3A7',
			'/insights?device=a1b2%3A7',
			'/insights/route-analysis?device=a1b2%3A7',
			// The gear unfolds the card's own part; the last one opens the sheet.
			null,
			null
		]);
		expect(actions[2].querySelector('.material-icons')?.textContent).toBe('timeline');
		expect(actions[3].querySelector('.material-icons')?.textContent).toBe('route');
	});

	it('an account without stats access gets no Route analysis action, but keeps Pulse', async () => {
		page.set({
			url: new URL('http://km.test/map'),
			data: { user: { isAdmin: false }, authorizedDevices: [] }
		});
		const { getByTestId } = render(DeviceCard, { devices, prefs });
		pick('a1b2:7');
		await tick();
		const names = [...getByTestId('device-card').querySelectorAll('[data-action]')].map((a) =>
			a.getAttribute('data-action')
		);
		expect(names).toEqual(['Replay', 'Drives', 'Pulse', 'Device settings', 'Name this place']);
	});

	it('the same id on two servers: each name, row values and page link stay its own', async () => {
		const { getByTestId } = render(DeviceCard, { devices, prefs });
		pick('osm:7');
		await tick();
		const card = getByTestId('device-card');
		expect(card).toHaveTextContent('OsmAnd phone');
		expect(card.querySelector('[data-row=speed] td')?.textContent).toBe('19 km/h');
		expect(card.querySelector('[data-action=Replay]')?.getAttribute('href')).toBe(
			'/trip-replay?device=osm%3A7'
		);
		pick('a1b2:7');
		await tick();
		expect(getByTestId('device-card')).toHaveTextContent('Kala phone');
		expect(getByTestId('device-card').querySelector('[data-row=speed] td')?.textContent).toBe(
			'7.4 km/h'
		);
	});

	it('the gear unfolds "For you" with no way to the settings pages, and folds it again', async () => {
		const { queryByTestId, getByTestId, getByLabelText } = render(DeviceCard, { devices, prefs });
		pick('a1b2:7');
		await tick();
		const gear = getByLabelText('Device settings');
		expect(queryByTestId('device-you')).toBeNull();
		await fireEvent.click(gear);
		expect(gear).toHaveAttribute('aria-expanded', 'true');
		expect(getByTestId('device-you').querySelector('a')).toBeNull();
		await fireEvent.click(gear);
		expect(queryByTestId('device-you')).toBeNull();
	});

	/** The card with its list of values open. */
	async function values(
		given: Partial<typeof USER_PREFS_DEFAULTS> = {},
		device = 'a1b2:7'
	) {
		const card = render(DeviceCard, { devices, prefs: { ...prefs, ...given } });
		pick(device);
		await tick();
		await fireEvent.click(card.getByLabelText('Device settings'));
		await fireEvent.click(card.getByText('Values on this card'));
		return card;
	}
	const line = (k: string) => document.querySelector(`[data-value="${k}"]`)!;
	const lines = () =>
		[...document.querySelectorAll<HTMLElement>('[data-value]')].map((e) => e.dataset.value);
	const rows = () => [...document.querySelectorAll<HTMLElement>('tr')].map((r) => r.dataset.row);

	it('the list of values: chosen first, the rows follow each switch, no line moves', async () => {
		const { sent, stored } = heldWrites();
		try {
			const { queryByTestId, getByTestId, getByText, getByLabelText } = await values({
				positionItems: 'address,speed,custom'
			});
			expect(queryByTestId('device-you')).toBeNull();
			const first = lines();
			expect(first.slice(0, 4)).toEqual(['address', 'speed', 'custom', 'fixTime']);
			expect(line('speed')).toHaveTextContent('7.4 km/h');
			expect(line('odometer')).toHaveTextContent('–');
			await fireEvent.click(line('address'));
			expect(rows()).toEqual(['speed']);
			await fireEvent.click(line('address'));
			expect(rows()).toEqual(['speed', 'address']);
			// The last one stays on: an empty choice reads as the default.
			await fireEvent.click(line('address'));
			await fireEvent.click(line('custom'));
			await fireEvent.click(line('speed'));
			expect(line('speed')).toHaveAttribute('aria-checked', 'true');
			expect(line('speed')).toHaveAttribute('title', expect.stringContaining('stays on'));
			await fireEvent.click(getByText('Default'));
			expect(line('fixTime')).toHaveAttribute('aria-checked', 'true');
			expect(document.querySelector('.dc-default')).toBeNull();
			expect(lines()).toEqual(first);
			stored();
			await vi.waitFor(() => expect(sent).toHaveLength(5));
			expect(sent).toEqual(
				['speed,custom', 'speed,custom,address', 'speed,custom', 'speed', ''].map((positionItems) => ({
					positionItems
				}))
			);
			await fireEvent.click(getByLabelText('Back'));
			expect(getByTestId('device-you')).toBeInTheDocument();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('"This device" starts as a copy, changes only that device, and goes back', async () => {
		const { sent, stored } = heldWrites();
		try {
			const { getByText, queryByText } = await values({
				positionItems: 'speed,address',
				deviceLooks: { 'a1b2:7': { icon: 'pets' } }
			});
			await fireEvent.click(getByText('This device'));
			expect(queryByText('Default')).toBeNull();
			await fireEvent.click(line('speed'));
			expect(rows()).toEqual(['address']);
			await fireEvent.click(line('address'));
			expect(line('address')).toHaveAttribute('aria-checked', 'true');
			await fireEvent.click(getByText('All devices'));
			expect(rows()).toEqual(['speed', 'address']);
			stored();
			await vi.waitFor(() => expect(sent).toHaveLength(3));
			const looks = (own?: string) => ({
				deviceLooks: { 'a1b2:7': { icon: 'pets', ...(own && { positionItems: own }) } }
			});
			expect(sent).toEqual([looks('speed,address'), looks('address'), looks()]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('a device with its own list shows it, another one the common list', async () => {
		const { getByText } = await values({
			deviceLooks: { 'a1b2:7': { positionItems: 'address' } }
		});
		expect(rows()).toEqual(['address']);
		expect(getByText('This device')).toHaveAttribute('aria-checked', 'true');
		pick('osm:7');
		await tick();
		expect(rows()).toEqual(['speed', 'address']);
		// The list folds with another device, as "For you" does.
		expect(document.querySelector('[data-testid=device-values]')).toBeNull();
	});

	it('a choice that cannot be saved goes back', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) =>
				url === '/api/user/prefs'
					? Response.json({ message: 'no' }, { status: 500 })
					: Response.json({ shares: [] })
			)
		);
		try {
			await values();
			await fireEvent.click(line('speed'));
			await vi.waitFor(() => expect(line('speed')).toHaveAttribute('aria-checked', 'true'));
			expect(rows()).toContain('speed');
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('"For you" folds with another device and with the card', async () => {
		const { queryByTestId, getByLabelText } = render(DeviceCard, { devices, prefs });
		const unfold = async () => {
			await tick();
			await fireEvent.click(getByLabelText('Device settings'));
		};
		pick('a1b2:7');
		await unfold();
		pick('a1b2:8');
		await tick();
		expect(queryByTestId('device-you')).toBeNull();
		pick('a1b2:7');
		await tick();
		expect(queryByTestId('device-you')).toBeNull();
		await unfold();
		await fireEvent.click(getByLabelText('Close the card'));
		pick('a1b2:7');
		await tick();
		expect(queryByTestId('device-you')).toBeNull();
	});

	it('each switch writes its preference, a second tap builds on the first', async () => {
		const { sent, stored } = heldWrites();
		try {
			const { getByTestId, getByLabelText } = render(DeviceCard, {
				devices,
				prefs: { ...prefs, deviceLooks: { 'osm:7': { icon: 'train' } } }
			});
			LiveData.update((d) => ({ ...d, devices: { 'a1b2:7': { category: 'van' } as never } }));
			pick('a1b2:7');
			await tick();
			await fireEvent.click(getByLabelText('Device settings'));
			const you = getByTestId('device-you');
			const el = (q: string) => you.querySelector<HTMLElement>(q)!;
			const [main, atStart] = [...you.querySelectorAll('[role=switch]')];
			expect(el('[data-icon=airport_shuttle]')).toHaveAttribute('aria-checked', 'true');
			expect(el('[data-colour=auto]')).toHaveAttribute('aria-checked', 'true');
			await fireEvent.click(atStart);
			await fireEvent.click(el('[data-icon=pets]'));
			await fireEvent.click(el('[data-colour]:not([data-colour=auto])'));
			await fireEvent.click(main);
			expect(main).toHaveAttribute('aria-checked', 'true');
			stored();
			await vi.waitFor(() => expect(sent).toHaveLength(4));
			const other = { 'osm:7': { icon: 'train' } };
			const colour = Number(el('[data-colour]:not([data-colour=auto])').dataset.colour);
			expect(sent).toEqual([
				{ deviceLooks: { ...other, 'a1b2:7': { atStart: false } } },
				{ deviceLooks: { ...other, 'a1b2:7': { atStart: false, icon: 'pets' } } },
				{ deviceLooks: { ...other, 'a1b2:7': { atStart: false, icon: 'pets', color: colour } } },
				{ mainDevice: 'a1b2:7' }
			]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('picking the automatic colour and the category icon stores nothing for them', async () => {
		const { sent, stored } = heldWrites();
		try {
			const { getByTestId, getByLabelText } = render(DeviceCard, {
				devices,
				prefs: { ...prefs, deviceLooks: { 'a1b2:7': { color: 2, icon: 'pets' } } }
			});
			pick('a1b2:7');
			await tick();
			await fireEvent.click(getByLabelText('Device settings'));
			const you = getByTestId('device-you');
			await fireEvent.click(you.querySelector('[data-colour=auto]')!);
			await fireEvent.click(you.querySelector('[data-icon=location_on]')!);
			stored();
			await vi.waitFor(() => expect(sent).toHaveLength(2));
			expect(sent[1]).toEqual({ deviceLooks: {} });
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
