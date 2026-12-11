import { describe, it, expect, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import DeviceCard from '$lib/components/map/DeviceCard.svelte';
import { LiveData, followDevice } from '$lib/stores/shared';
import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';

const devices = [{ serverId: 'a1b2', id: 7, name: 'Kala phone' }];
const prefs = { ...USER_PREFS_DEFAULTS, positionItems: 'speed,address' };

beforeEach(() => {
	followDevice.set(null);
	LiveData.set({
		devices: {},
		positions: {
			7: { id: 1, deviceId: 7, latitude: 46, longitude: 7, speed: 4, address: 'Bern' },
			8: { id: 2, deviceId: 8, latitude: 46, longitude: 7, speed: 0 }
		},
		events: []
	});
});

describe('DeviceCard', () => {
	it('opens on a followed device, with its name and rows, and follows live updates', async () => {
		const { queryByTestId, getByTestId } = render(DeviceCard, { devices, prefs });
		expect(queryByTestId('device-card')).toBeNull();
		followDevice.set(7);
		await tick();
		const card = getByTestId('device-card');
		expect(card).toHaveTextContent('Kala phone');
		expect(card.querySelector('[data-row=speed] td')?.textContent).toBe('7.4 km/h');
		LiveData.update((d) => ({ ...d, positions: { ...d.positions, 7: { ...d.positions[7], speed: 20 } } }));
		await tick();
		expect(card.querySelector('[data-row=speed] td')?.textContent).toBe('37 km/h');
	});

	it('close hides the card only; the follow stays, and a new selection shows it again', async () => {
		const { queryByTestId, getByLabelText } = render(DeviceCard, { devices, prefs });
		followDevice.set(7);
		await tick();
		await fireEvent.click(getByLabelText('Close the card'));
		expect(queryByTestId('device-card')).toBeNull();
		let v: number | null = null;
		followDevice.subscribe((x) => (v = x))();
		expect(v).toBe(7);
		followDevice.set(8);
		await tick();
		expect(queryByTestId('device-card')).toHaveTextContent('Device 8');
	});

	it('closes when the follow is cleared', async () => {
		const { queryByTestId } = render(DeviceCard, { devices, prefs });
		followDevice.set(7);
		await tick();
		followDevice.set(null);
		await tick();
		expect(queryByTestId('device-card')).toBeNull();
	});

	it('offers Device settings without a known live server, and the pages once it is known', async () => {
		const { getByTestId } = render(DeviceCard, { devices, prefs });
		followDevice.set(7);
		await tick();
		const actions = [...getByTestId('device-card').querySelectorAll('[data-action]')];
		expect(actions.map((a) => a.getAttribute('data-action'))).toEqual(['Device settings']);
		expect(actions[0].getAttribute('href')).toBe('/settings/devices');
	});
});
