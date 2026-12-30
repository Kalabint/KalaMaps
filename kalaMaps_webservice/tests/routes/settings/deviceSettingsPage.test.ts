import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';

const nav = vi.hoisted(() => ({
	invalidateAll: vi.fn(),
	goto: vi.fn(),
	beforeNavigate: vi.fn(),
	/** Where the page was reached from; null = opened by its address. */
	from: null as { url: URL } | null,
	afterNavigate: vi.fn()
}));
vi.mock('$app/navigation', () => nav);
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return { page: writable({ url: new URL('http://km.test/'), data: {} }) };
});
vi.mock('$lib/utils/live/traccar_ws', () => ({ openTRCWebSocket: vi.fn() }));

import Page from '../../../src/routes/(protected)/settings/devices/[ref]/+page.svelte';
import { LiveData } from '$lib/stores/shared';
import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';

const REF = 'a1b2:7';
type Sent = [method: string, url: string, body: Record<string, unknown>];

function open({
	admin = true,
	source = 'traccar',
	prefs = {} as Partial<typeof USER_PREFS_DEFAULTS>,
	note = null as string | null,
	refuse = ''
} = {}) {
	const sent: Sent[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			if (!init?.method) return Response.json({ parked: null, devices: [] });
			sent.push([init.method, url, JSON.parse(String(init.body))]);
			return refuse && url.endsWith(refuse)
				? Response.json({ message: 'Already taken' }, { status: 409 })
				: Response.json({ ok: true });
		})
	);
	const values = { name: 'Invented van', category: 'van', model: 'M1', phone: null, note };
	const page = render(Page, {
		data: {
			ref: REF,
			details: { source, edited: [], values },
			canEdit: admin,
			values: { door: { value: true, at: Date.now() - 3_600_000 } },
			prefs: { ...USER_PREFS_DEFAULTS, positionItems: 'speed,address', ...prefs },
			everyDevice: [
				{
					serverId: 'a1b2',
					id: 7,
					name: 'Invented van',
					uniqueId: 'van-1',
					disabled: false,
					category: 'van'
				}
			]
		} as never
	});
	const field = (label: string) => page.getByLabelText(label, { exact: true }) as HTMLInputElement;
	const type = (label: string, value: string) =>
		fireEvent.input(field(label), { target: { value } });
	const save = async () => {
		await fireEvent.click(page.getByText('Save'));
		await vi.waitFor(() => expect(page.getByText('Save')).toBeEnabled());
	};
	return { ...page, sent, field, type, save };
}
const line = (k: string) => document.querySelector(`[data-value="${k}"]`)!;
const lines = () =>
	[...document.querySelectorAll<HTMLElement>('[data-value]')].map((e) => e.dataset.value);
const tick_ = (k: string) => line(k).querySelector('input')!;

beforeEach(() => {
	cleanup();
	vi.clearAllMocks();
	vi.spyOn(history, 'back').mockImplementation(() => {});
	nav.from = null;
	nav.afterNavigate.mockImplementation((fn) => fn({ from: nav.from }));
	LiveData.set({
		devices: {},
		positions: {
			[REF]: {
				id: 1,
				deviceId: 7,
				latitude: 46,
				longitude: 7,
				speed: 4,
				fixTime: new Date().toISOString(),
				attributes: { io36: 1 }
			}
		},
		events: []
	});
});

describe('the settings page of a device', () => {
	it('stores nothing before Save, then everything at once', async () => {
		const p = open({ source: 'osmand' });
		await p.type('Name', 'Bus');
		await p.type('Identifier', 'van-2');
		await p.type('Note', 'Key in the office');
		await fireEvent.click(p.getByRole('button', { name: /Category/ }));
		await fireEvent.click(p.getByRole('option', { name: /Truck/ }));
		await fireEvent.click(p.getByLabelText('Main device'));
		await fireEvent.click(p.getByLabelText('Show tracks when the map opens'));
		await fireEvent.click(p.container.querySelector('[data-colour]:not([data-colour=auto])')!);
		await fireEvent.click(tick_('io36'));
		expect(p.sent).toEqual([]);

		await p.save();
		expect(p.sent).toEqual([
			['PATCH', '/api/devices/7/phone', { serverId: 'a1b2', uniqueId: 'van-2' }],
			[
				'PATCH',
				'/api/devices/7/details',
				{ serverId: 'a1b2', name: 'Bus', category: 'truck', note: 'Key in the office' }
			],
			[
				'PUT',
				'/api/user/prefs',
				{
					positionItems: 'speed,address,io36',
					deviceLooks: { [REF]: { color: expect.any(Number), atStart: false } },
					mainDevice: REF
				}
			]
		]);
		expect(nav.goto).toHaveBeenCalledWith('/settings/devices');
	});

	it('goes back to where one came from, by Save and by Cancel, Cancel storing nothing', async () => {
		nav.from = { url: new URL('http://km.test/map') };
		const p = open();
		await p.type('Name', 'Bus');
		await fireEvent.click(p.getByText('Cancel'));
		expect(history.back).toHaveBeenCalledTimes(1);
		expect(p.sent).toEqual([]);
		await p.save();
		expect(history.back).toHaveBeenCalledTimes(2);
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('stays with the error above the buttons when a write is refused', async () => {
		const p = open({ source: 'osmand', refuse: '/phone' });
		await p.type('Identifier', 'taken');
		await p.type('Name', 'Bus');
		await p.save();
		expect(p.getByRole('alert')).toHaveTextContent('Already taken');
		expect(p.sent).toHaveLength(1);
		expect(nav.goto).not.toHaveBeenCalled();
		expect(p.field('Name').value).toBe('Bus');
	});

	it('gives a field emptied back to the sync, the name keeping its value until then', async () => {
		const p = open();
		await p.type('Name', '');
		await p.type('Model', '');
		await p.save();
		expect(p.sent).toEqual([
			['PATCH', '/api/devices/7/details', { serverId: 'a1b2', model: '', reset: ['name', 'model'] }]
		]);
	});

	it('only empties a field of a device without a sync', async () => {
		const p = open({ source: 'osmand' });
		await p.type('Model', '');
		await p.save();
		expect(p.sent[0][2]).toEqual({ serverId: 'a1b2', model: '' });
	});

	it('changes the identifier of a phone alone, and offers its QR code', async () => {
		const traccar = open();
		expect(traccar.field('Identifier')).toBeDisabled();
		expect(traccar.queryByText('QR code')).toBeNull();
		cleanup();
		const phone = open({ source: 'osmand' });
		expect(phone.field('Identifier')).toBeEnabled();
		expect(phone.getByText('QR code')).toBeTruthy();
	});

	it('lets a user set their own things and no detail', async () => {
		const p = open({ admin: false, source: 'osmand' });
		for (const label of ['Name', 'Identifier', 'Phone', 'Model', 'Contact', 'Note'])
			expect(p.field(label), label).toBeDisabled();
		expect(p.getByRole('button', { name: /Category/ })).toBeDisabled();
		expect(p.queryByText('QR code')).toBeNull();
		await fireEvent.click(p.getByLabelText('Main device'));
		await p.save();
		expect(p.sent).toEqual([['PUT', '/api/user/prefs', { mainDevice: REF }]]);
	});

	it('ticks the list for all devices, or for this one as a copy of it', async () => {
		const p = open();
		const all = p.getByLabelText('For all devices') as HTMLInputElement;
		expect(all.checked).toBe(true);
		await fireEvent.click(all);
		await fireEvent.click(tick_('speed'));
		// the common list is as it was
		await fireEvent.click(all);
		expect(tick_('speed').checked).toBe(true);
		await fireEvent.click(all);
		expect(tick_('speed').checked).toBe(false);
		await p.save();
		expect(p.sent).toEqual([
			['PUT', '/api/user/prefs', { deviceLooks: { [REF]: { positionItems: 'address' } } }]
		]);
	});

	it('drops the list of its own when ticked for all again', async () => {
		const p = open({ prefs: { deviceLooks: { [REF]: { positionItems: 'io36' } } } });
		await fireEvent.click(p.getByLabelText('For all devices'));
		await p.save();
		expect(p.sent).toEqual([['PUT', '/api/user/prefs', { deviceLooks: {} }]]);
	});

	it('lists what it sends, the latter with its age, and the note only where there is one', async () => {
		const p = open();
		await tick();
		expect(line('door')).toHaveTextContent('Yes (1h ago)');
		expect(line('address')).toHaveTextContent('not sent by this device');
		expect(line('io36')).toHaveAttribute('title', 'io36');
		expect(lines()).not.toContain('note');
		await p.type('Note', 'Key in the office');
		expect(line('note')).toHaveTextContent('Key in the office');
		// the last one ticked stays on
		await fireEvent.click(tick_('address'));
		expect(tick_('speed')).toBeDisabled();
	});

	it('searches by name, key and value, and ticks only the lines shown', async () => {
		const p = open();
		const search = p.getByLabelText('Search attributes');
		const all = p.getByLabelText('Tick or untick all attributes shown') as HTMLInputElement;
		const find = (q: string) => fireEvent.input(search, { target: { value: q } });
		for (const [q, key] of [
			['parked si', 'parkedSince'],
			['IO36', 'io36'],
			['yes', 'door']
		]) {
			await find(q);
			expect(lines(), q).toContain(key);
			expect(lines(), q).not.toContain('speed');
		}
		await find('s');
		expect(all.indeterminate).toBe(true);
		await find('io36');
		await fireEvent.click(all);
		expect(tick_('io36').checked).toBe(true);
		await find('');
		await p.save();
		expect(p.sent).toEqual([['PUT', '/api/user/prefs', { positionItems: 'speed,address,io36' }]]);
	});

	it('unticking all leaves the first, and says so', async () => {
		const p = open();
		const all = p.getByLabelText('Tick or untick all attributes shown') as HTMLInputElement;
		await fireEvent.click(all);
		expect(all).toHaveAttribute('title', expect.stringContaining('one stays ticked'));
		await fireEvent.click(all);
		expect(lines().filter((k) => tick_(k!).checked)).toEqual([lines()[0]]);
	});

	it('hides the device for this user alone, and takes the flag off again', async () => {
		const p = open({ admin: false });
		const box = p.getByLabelText('Hide this device');
		expect(box.closest('label')).toHaveAttribute(
			'title',
			'It leaves the map and the device lists. Its data goes on being loaded.'
		);
		await fireEvent.click(box);
		await p.save();
		expect(p.sent).toEqual([
			['PUT', '/api/user/prefs', { deviceLooks: { [REF]: { hidden: true } } }]
		]);
		cleanup();
		const again = open({ prefs: { deviceLooks: { [REF]: { hidden: true } } } });
		await fireEvent.click(again.getByLabelText('Hide this device'));
		await again.save();
		expect(again.sent).toEqual([['PUT', '/api/user/prefs', { deviceLooks: {} }]]);
	});
});
