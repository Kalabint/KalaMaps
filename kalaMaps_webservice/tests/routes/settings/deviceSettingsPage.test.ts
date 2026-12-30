import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';

vi.mock('$app/navigation', () => ({
	invalidateAll: vi.fn(),
	afterNavigate: vi.fn(),
	beforeNavigate: vi.fn()
}));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return { page: writable({ url: new URL('http://km.test/'), data: {} }) };
});
vi.mock('$lib/utils/live/traccar_ws', () => ({ openTRCWebSocket: vi.fn() }));

import Page from '../../../src/routes/(protected)/settings/devices/[ref]/+page.svelte';
import { LiveData } from '$lib/stores/shared';
import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';

const REF = 'a1b2:7';

/** The page over a device with stored values, its writes held until `stored()`. */
function open(given: Partial<typeof USER_PREFS_DEFAULTS> = {}, status = 200) {
	const sent: unknown[] = [];
	let stored!: () => void;
	const answer = new Promise<void>((r) => (stored = r));
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			if (url === '/api/user/prefs') {
				sent.push(JSON.parse(String(init?.body)));
				await answer;
				return Response.json({ message: 'no' }, { status });
			}
			return Response.json({ parked: null });
		})
	);
	LiveData.set({
		devices: { [REF]: { id: 7 } },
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
	const page = render(Page, {
		data: {
			ref: REF,
			details: { source: 'traccar', edited: [], values: { name: 'Invented van' } },
			canEdit: false,
			values: { door: { value: true, at: Date.now() - 3_600_000 } },
			prefs: { ...USER_PREFS_DEFAULTS, positionItems: 'speed,address', ...given },
			authorizedDevices: [
				{ serverId: 'a1b2', id: 7, name: 'Invented van', disabled: false, category: 'van' }
			]
		} as never
	});
	return { ...page, sent, stored };
}
const line = (k: string) => document.querySelector(`[data-value="${k}"]`)!;
const lines = () => [...document.querySelectorAll<HTMLElement>('[data-value]')].map((e) => e.dataset.value);
const box = (k: string) => line(k).querySelector('input')!;

describe('the settings page of a device', () => {
	it('lists what it sends now and of late, the latter with its age', async () => {
		open();
		await tick();
		expect(lines().slice(0, 2)).toEqual(['speed', 'parkedSince']);
		expect(line('speed')).toHaveTextContent('7.4 km/h');
		expect(line('io36')).not.toHaveTextContent('ago');
		expect(line('door')).toHaveTextContent('Yes (1h ago)');
		expect(line('address')).toHaveTextContent('not sent by this device');
		expect(lines().at(-1)).toBe('address');
		// A key that turns up joins at the end.
		LiveData.update((d) => ({
			...d,
			positions: {
				[REF]: { ...d.positions[REF], fixTime: new Date().toISOString(), attributes: { io9: 2 } }
			}
		}));
		await tick();
		expect(lines().at(-1)).toBe('io9');
	});

	it('writes each switch, a second tap on the first, and moves no line', async () => {
		const { sent, stored, getByText, getByLabelText, container } = open();
		await tick();
		const first = lines();
		await fireEvent.click(box('io36'));
		await fireEvent.click(box('speed'));
		await fireEvent.click(box('address'));
		// The last one stays on.
		expect(box('io36')).toBeDisabled();
		await fireEvent.click(getByText('Default'));
		await fireEvent.click(getByText('This device'));
		await fireEvent.click(box('address'));
		await fireEvent.click(getByLabelText('Main device'));
		await fireEvent.click(container.querySelector('[data-icon=pets]')!);
		// The default names a key it does not send: that one joins at the end.
		expect(lines()).toEqual([...first, 'totalDistance']);
		stored();
		await vi.waitFor(() => expect(sent).toHaveLength(8));
		const own = (positionItems: string) => ({ [REF]: { positionItems } });
		expect(sent).toEqual([
			{ positionItems: 'speed,address,io36' },
			{ positionItems: 'address,io36' },
			{ positionItems: 'io36' },
			{ positionItems: '' },
			{ deviceLooks: own(USER_PREFS_DEFAULTS.positionItems) },
			{ deviceLooks: own('fixTime,speed,parkedSince,totalDistance') },
			{ mainDevice: REF },
			{ deviceLooks: { [REF]: { ...own('fixTime,speed,parkedSince,totalDistance')[REF], icon: 'pets' } } }
		]);
		vi.unstubAllGlobals();
	});

	it('a choice that cannot be saved goes back and says why', async () => {
		const { stored, container } = open({}, 500);
		await tick();
		await fireEvent.click(box('speed'));
		expect(box('speed')).not.toBeChecked();
		stored();
		await vi.waitFor(() => expect(box('speed')).toBeChecked());
		expect(container.querySelector('.notice')).toHaveTextContent('no');
		vi.unstubAllGlobals();
	});
});
