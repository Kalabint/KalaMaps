// The statistics pages' device picker: the menu's order, the arrows, the star.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import DevicePicker from '../../../src/lib/components/insights/DevicePicker.svelte';
import { startDevice } from '../../../src/lib/utils/deviceGroups';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(() => Promise.resolve()) }));

const device = (key: string, serverName: string, lastFixMs: number | null) => ({
	key,
	name: `name ${key}`,
	serverId: serverName,
	serverName,
	lastFixMs
});
const devices = [
	device('old', 'A', 1_000),
	device('never', 'A', null),
	device('other', 'B', 9_000),
	device('new', 'A', 5_000)
];
const ORDER = ['new', 'old', 'never', 'other'];

const setup = (selected: string | null, mainDevice: string | null = null) => {
	const onpick = vi.fn();
	const view = render(DevicePicker, { props: { devices, selected, onpick, mainDevice } });
	const button = (name: string) => view.getByRole('button', { name }) as HTMLButtonElement;
	const menu = view.getByRole('combobox', { name: 'Device' }) as HTMLSelectElement;
	const star = () => view.container.querySelector<HTMLButtonElement>('.star')!;
	return { ...view, onpick, button, menu, star };
};
const picks = (menu: HTMLSelectElement) => [...menu.options].filter((o) => !o.disabled);
const answer = (ok: boolean) => new Response(ok ? null : '{}', { status: ok ? 200 : 500 });
const settle = () => new Promise((r) => setTimeout(r));

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('DevicePicker', () => {
	it('lists per server, newest position first, the main one marked', () => {
		const { menu } = setup('old', 'old');
		expect(picks(menu).map((o) => o.value)).toEqual(ORDER);
		expect(picks(menu).map((o) => o.text.startsWith('★'))).toEqual([false, true, false, false]);
		expect(menu.value).toBe('old');
	});

	it('steps in menu order and stops at both ends', async () => {
		const mid = setup('never');
		await fireEvent.click(mid.button('Previous device'));
		await fireEvent.click(mid.button('Next device'));
		expect(mid.onpick.mock.calls).toEqual([['old'], ['other']]);
		cleanup();
		const first = setup('new');
		expect(first.button('Previous device').disabled).toBe(true);
		expect(first.button('Next device').disabled).toBe(false);
		cleanup();
		const last = setup('other');
		expect(last.button('Previous device').disabled).toBe(false);
		expect(last.button('Next device').disabled).toBe(true);
	});

	it('hands a pick from the menu to the page', async () => {
		const { menu, onpick } = setup(null);
		await fireEvent.change(menu, { target: { value: 'other' } });
		expect(onpick).toHaveBeenCalledWith('other');
	});

	it('stores the star and marks the device once saved; a second tap unsets it', async () => {
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => answer(true));
		vi.stubGlobal('fetch', fetchMock);
		const { star, menu } = setup('old');
		for (const [main, marked] of [
			['old', true],
			[null, false]
		] as const) {
			await fireEvent.click(star());
			await settle();
			const [url, init] = fetchMock.mock.lastCall!;
			expect([url, init.method, init.body]).toEqual([
				'/api/user/prefs',
				'PUT',
				JSON.stringify({ mainDevice: main })
			]);
			expect(star().classList.contains('on')).toBe(marked);
			expect(picks(menu)[1].text.startsWith('★')).toBe(marked);
		}
	});

	it('leaves the star as it was when saving fails', async () => {
		for (const fetchMock of [
			vi.fn(async () => answer(false)),
			vi.fn(async () => Promise.reject(new Error('offline')))
		]) {
			vi.stubGlobal('fetch', fetchMock);
			const { star } = setup('old', 'new');
			await fireEvent.click(star());
			await settle();
			expect(fetchMock).toHaveBeenCalled();
			expect(star().classList.contains('on')).toBe(false);
			cleanup();
		}
	});
});

describe('startDevice', () => {
	it('takes the linked device, else the main one, else the newest', () => {
		expect(startDevice(devices, 'old', 'new')).toBe('old');
		expect(startDevice(devices, 'gone', 'never')).toBe('never');
		expect(startDevice(devices, null, 'gone')).toBe('other');
		expect(startDevice([], 'old', 'new')).toBeNull();
	});
});
