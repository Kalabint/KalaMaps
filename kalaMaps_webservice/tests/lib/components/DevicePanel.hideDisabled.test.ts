// "Hide disabled devices (N)": the panel's box is the preference itself.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import DevicePanel, { listDevices } from '$lib/components/map/DevicePanel.svelte';
import { USER_PREFS_DEFAULTS, type UserPrefs } from '$lib/userPrefs';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(() => Promise.resolve()) }));

const all = [
	{ serverId: 'a', id: 1, name: 'First', disabled: false },
	{ serverId: 'a', id: 2, name: 'Off', disabled: true },
	{ serverId: 'a', id: 3, name: 'Third', disabled: false }
];
const prefsOf = (over: Partial<UserPrefs> = {}): UserPrefs => ({
	...USER_PREFS_DEFAULTS,
	hideDisabledDevices: false,
	...over
});

const setup = (prefs: UserPrefs, props: Record<string, unknown> = {}) => {
	const onhide = vi.fn();
	const listed = listDevices(all, prefs);
	const view = render(DevicePanel, {
		props: { ...listed, prefs, showRange: false, onhide, ...props }
	});
	const box = () => view.container.querySelector<HTMLInputElement>('.hide-disabled input');
	return { ...view, onhide, box };
};
const settle = () => new Promise((r) => setTimeout(r));
const answer = (status: number) => {
	const fetchMock = vi.fn(
		async (_url: string, _init: RequestInit) => new Response('{}', { status })
	);
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
};

beforeEach(() => {
	Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('listDevices', () => {
	it('counts the disabled devices with the pref off or on, without those the user hid', () => {
		expect(listDevices(all, prefsOf()).disabledCount).toBe(1);
		expect(listDevices(all, prefsOf()).devices).toHaveLength(3);
		const on = listDevices(all, prefsOf({ hideDisabledDevices: true }));
		expect([on.devices.map((d) => d.id), on.disabledCount]).toEqual([[1, 3], 1]);
		const own = prefsOf({ deviceLooks: { 'a:2': { hidden: true } } });
		expect(listDevices(all, own).disabledCount).toBe(0);
	});
});

describe('DevicePanel, disabled devices', () => {
	it('has the box unticked while the pref is off; a tick saves it', async () => {
		const fetchMock = answer(200);
		const { box, container, onhide } = setup(prefsOf({ mainDevice: 'a:3' }));
		expect(container.textContent).toContain('Hide disabled devices (1)');
		expect(box()!.checked).toBe(false);
		await fireEvent.click(box()!);
		await settle();
		const [url, init] = fetchMock.mock.lastCall!;
		expect([url, init.method, init.body]).toEqual([
			'/api/user/prefs',
			'PUT',
			JSON.stringify({ hideDisabledDevices: true })
		]);
		expect(box()!.checked).toBe(true);
		expect(onhide).toHaveBeenCalledWith(new Set(['a:2']), { serverId: 'a', deviceId: 3 });
	});

	it('stays ticked while the pref is on, and unticking hides nothing', async () => {
		const fetchMock = answer(200);
		const { box, onhide } = setup(prefsOf({ hideDisabledDevices: true }));
		expect(box()!.checked).toBe(true);
		await fireEvent.click(box()!);
		await settle();
		expect(fetchMock.mock.lastCall![1].body).toBe(JSON.stringify({ hideDisabledDevices: false }));
		expect(box()!.checked).toBe(false);
		expect(onhide).not.toHaveBeenCalled();
	});

	it('puts the tick back when the save fails', async () => {
		answer(500);
		const { box, onhide } = setup(prefsOf());
		await fireEvent.click(box()!);
		await settle();
		expect(box()!.checked).toBe(false);
		expect(onhide).not.toHaveBeenCalled();
	});

	it('has no box without a disabled device', () => {
		const { box } = setup(prefsOf(), { disabledCount: 0 });
		expect(box()).toBeNull();
	});
});
