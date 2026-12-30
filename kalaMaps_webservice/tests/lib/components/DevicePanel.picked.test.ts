// The panel on a page of one device: the pick, the closed line's arrow keys, the star.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import DevicePanel from '$lib/components/map/DevicePanel.svelte';
import { selectedDevices } from '$lib/stores/devices';
import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(() => Promise.resolve()) }));

// Listed per server in the servers' name order, within a server as given.
const devices = [
	{ serverId: 'b', id: 1, name: 'Third' },
	{ serverId: 'a', id: 1, name: 'First' },
	{ serverId: 'a', id: 2, name: 'Second' }
];
const serverNames = { a: 'Alpha', b: 'Beta' };

const setup = (picked: string | null, mainDevice: string | null = null) => {
	const onpick = vi.fn();
	const view = render(DevicePanel, {
		props: {
			devices,
			serverNames,
			prefs: { ...USER_PREFS_DEFAULTS, mainDevice },
			showRange: false,
			open: false,
			picked,
			onpick
		}
	});
	const q = <T extends Element>(s: string) => view.container.querySelector<T>(s)!;
	return {
		...view,
		onpick,
		line: () => q<HTMLButtonElement>('.fold-line'),
		star: () => q<HTMLButtonElement>('.star'),
		row: (key: string) => q<HTMLElement>(`[data-key="${key}"]`)
	};
};
const settle = () => new Promise((r) => setTimeout(r));

beforeEach(() => {
	Element.prototype.scrollIntoView = vi.fn();
	selectedDevices.setAll([{ serverId: 'b', deviceId: 1 }]);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('DevicePanel with one device', () => {
	it('shows the page’s device, not the shared selection, and no ticks', () => {
		const { line, row, container } = setup('a:2');
		expect(line().textContent).toContain('Second');
		expect(row('a:2').classList.contains('followed')).toBe(true);
		expect(row('b:1').classList.contains('selected')).toBe(false);
		expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
	});

	it('a row picks its device and leaves the shared selection alone', async () => {
		const { row, onpick } = setup('a:2');
		await fireEvent.click(row('b:1'));
		expect(onpick).toHaveBeenCalledWith({ serverId: 'b', deviceId: 1 });
		expect(get(selectedDevices)).toEqual([{ serverId: 'b', deviceId: 1 }]);
	});

	it('steps in list order with the arrow keys and stops at both ends', async () => {
		const mid = setup('a:2');
		await fireEvent.keyDown(mid.line(), { key: 'ArrowUp' });
		await fireEvent.keyDown(mid.line(), { key: 'ArrowRight' });
		expect(mid.onpick.mock.calls.map(([r]) => `${r.serverId}:${r.deviceId}`)).toEqual([
			'a:1',
			'b:1'
		]);
		cleanup();
		const last = setup('b:1');
		await fireEvent.keyDown(last.line(), { key: 'ArrowDown' });
		expect(last.onpick).not.toHaveBeenCalled();
	});

	it('stores the star; a second tap unsets it', async () => {
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
		vi.stubGlobal('fetch', fetchMock);
		const { star } = setup('a:2');
		for (const [main, on] of [
			['a:2', true],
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
			expect(star().classList.contains('on')).toBe(on);
		}
	});

	it('leaves the star as it was when saving fails', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Promise.reject(new Error('offline')))
		);
		const { star } = setup('a:2', 'a:1');
		await fireEvent.click(star());
		await settle();
		expect(star().classList.contains('on')).toBe(false);
	});

	it('has no star and keeps the ticks where the selection is shared', () => {
		const { container } = render(DevicePanel, { devices, showRange: false, open: false });
		expect(container.querySelector('.star')).toBeNull();
		expect(container.querySelectorAll('input[type="checkbox"]').length).toBeGreaterThan(0);
	});
});
