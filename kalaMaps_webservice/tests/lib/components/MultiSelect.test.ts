import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));

import DeviceMultiSelect from '../../../src/lib/components/DeviceMultiSelect.svelte';
import PreferencesPage from '../../../src/routes/(protected)/settings/preferences/+page.svelte';
import { DEFAULT_POSITION_ITEMS } from '../../../src/lib/userPrefs';

const field = (c: HTMLElement) => c.querySelector('.field') as HTMLElement;
const chips = (c: HTMLElement) =>
	[...c.querySelectorAll('.chip')].map((e) => e.firstChild?.textContent?.trim() ?? '');
const open = async (c: HTMLElement) => {
	await fireEvent.click(field(c));
	await waitFor(() => expect(c.querySelector('.panel')).toBeTruthy());
	return c.querySelector('.filter') as HTMLInputElement;
};
const opt = (c: HTMLElement, text: string) =>
	[...c.querySelectorAll('.opt')].find((o) => o.textContent?.includes(text)) as HTMLElement;

describe('DeviceMultiSelect (on the shared MultiSelect)', () => {
	const devices = [
		{ id: 1, name: 'Kala phone', disabled: false },
		{ id: 52, name: 'Bus 52', disabled: true },
		{ id: 7, name: 'Bike', disabled: false }
	];

	it('posts the selection as deviceIds hidden inputs, in the order ticked', async () => {
		const { container } = render(DeviceMultiSelect, { devices, selected: [7] });
		const hidden = () =>
			[...container.querySelectorAll('input[type=hidden][name=deviceIds]')].map(
				(i) => (i as HTMLInputElement).value
			);
		expect(hidden()).toEqual(['7']);
		await open(container);
		await fireEvent.click(opt(container, 'Kala phone'));
		expect(hidden()).toEqual(['7', '1']);
	});

	it('finds a device by its number and acts All on the filtered list', async () => {
		const { container } = render(DeviceMultiSelect, { devices, selected: [] });
		const filter = await open(container);
		await fireEvent.input(filter, { target: { value: '52' } });
		expect([...container.querySelectorAll('.opt')]).toHaveLength(1);
		await fireEvent.click([...container.querySelectorAll('.pacts button')][0]);
		expect(chips(container)).toEqual(['Bus 52']);
		// The device picker never offers to add free text.
		await fireEvent.input(filter, { target: { value: 'zzz' } });
		expect(container.textContent).toContain('No device matches');
		expect(container.textContent).not.toContain('Add “');
	});
});

describe('Device card rows picker (preferences page)', () => {
	const fetchMock = vi.fn();
	const mount = (positionItems = DEFAULT_POSITION_ITEMS) =>
		render(PreferencesPage, {
			data: {
				prefs: {
					positionItems,
					speedMarks: null,
					deviceSecondary: 'status',
					hideDisabledDevices: false,
					deviceBatteryText: true,
					showInternalNames: false
				},
				serverSpeedMarks: [50, 80, 120],
				deviceSecondaryFields: [{ value: 'status', label: 'Status' }],
				passwordState: 'forbidden',
				username: 'u'
			} as never
		});
	// The page also reads the places list; only the saves count here.
	const saves = () => fetchMock.mock.calls.filter((c) => c[0] === '/api/user/prefs');
	const saved = () => saves().map((c) => JSON.parse(c[1].body).positionItems as string);

	beforeEach(() => {
		fetchMock.mockReset().mockResolvedValue(new Response('{}', { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
	});
	afterEach(() => vi.unstubAllGlobals());

	it('shows the stored order as chips with the known labels', () => {
		const { container } = mount('speed,fixTime');
		expect(chips(container)).toEqual(['Speed', 'Fix time']);
	});

	it('appends a newly ticked key at the end and saves the comma string', async () => {
		const { container } = mount('speed,fixTime');
		await open(container);
		await fireEvent.click(opt(container, 'Odometer'));
		expect(chips(container)).toEqual(['Speed', 'Fix time', 'Odometer']);
		expect(saves()[0][0]).toBe('/api/user/prefs');
		expect(saves()[0][1].method).toBe('PUT');
		expect(saved()).toEqual(['speed,fixTime,odometer']);
	});

	it('moves a key to the end when unticked and ticked again', async () => {
		const { container } = mount('speed,fixTime,address');
		await open(container);
		await fireEvent.click(opt(container, 'Speed'));
		await fireEvent.click(opt(container, 'Speed'));
		expect(saved().at(-1)).toBe('fixTime,address,speed');
	});

	it('offers an unknown key as typed, adds it, and lists it afterwards', async () => {
		const { container } = mount('speed');
		const filter = await open(container);
		await fireEvent.input(filter, { target: { value: 'rssi' } });
		await fireEvent.click(opt(container, 'Add “rssi”'));
		expect(chips(container)).toEqual(['Speed', 'rssi']);
		expect(saved()).toEqual(['speed,rssi']);
		// Now an ordinary option, so it can be unticked again.
		await fireEvent.input(filter, { target: { value: 'rssi' } });
		expect(opt(container, 'rssi')).toBeTruthy();
		expect(container.textContent).not.toContain('Add “');
	});

	it('adds the typed key on Enter and refuses text that is not a key name', async () => {
		const { container } = mount('speed');
		const filter = await open(container);
		await fireEvent.input(filter, { target: { value: 'my key' } });
		expect(container.textContent).not.toContain('Add “');
		await fireEvent.input(filter, { target: { value: 'wifi.rssi' } });
		await fireEvent.keyDown(filter, { key: 'Enter' });
		expect(saved()).toEqual(['speed,wifi.rssi']);
	});

	it('saves an empty string when every chip is removed (empty restores the default)', async () => {
		const { container } = mount('speed');
		await fireEvent.click(container.querySelector('.chip-x') as HTMLElement);
		expect(chips(container)).toEqual([]);
		expect(saved()).toEqual(['']);
		expect(container.querySelector('.placeholder')?.textContent).toContain('default');
	});
});
