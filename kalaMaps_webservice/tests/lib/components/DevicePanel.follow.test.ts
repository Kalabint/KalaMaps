import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import DevicePanel from '$lib/components/map/DevicePanel.svelte';
import { followDevice, LiveData } from '$lib/stores/shared';

// The same device id on two servers is two devices: a row follows, and wears the
// highlight for, its own (server, id) only.
const devices = [
	{ serverId: 'trc', id: 1, name: 'Traccar one', uniqueId: 'u1' },
	{ serverId: 'osm', id: 1, name: 'Phone one', uniqueId: 'u2' }
];
const props = { t_start: new Date(0), t_end: new Date(1), devices };
const row = (container: HTMLElement, key: string) =>
	container.querySelector(`[data-key="${key}"]`) as HTMLElement;

beforeEach(() => {
	// The card opens on a first click only on /map, which these clicks assume.
	window.history.replaceState({}, '', '/map');
	// jsdom has no scrollIntoView; the panel scrolls the followed row into view.
	Element.prototype.scrollIntoView = vi.fn();
	followDevice.set(null);
	LiveData.set({ devices: {}, positions: {}, events: [] });
});

describe('DevicePanel follow', () => {
	it('a row click follows that row\'s own ref, not a bare id', async () => {
		const { container } = render(DevicePanel, props);
		await fireEvent.click(row(container, 'osm:1'));
		expect(get(followDevice)).toBe('osm:1');
		await fireEvent.click(row(container, 'trc:1'));
		expect(get(followDevice)).toBe('trc:1');
		await fireEvent.click(row(container, 'trc:1'));
		expect(get(followDevice)).toBeNull();
	});

	it('only the followed ref\'s row is highlighted when ids collide', async () => {
		const { container } = render(DevicePanel, props);
		followDevice.set('osm:1');
		await tick();
		expect(row(container, 'osm:1').classList.contains('followed')).toBe(true);
		expect(row(container, 'trc:1').classList.contains('followed')).toBe(false);
	});

	it('each row reads its own server\'s live status', async () => {
		const { container } = render(DevicePanel, props);
		LiveData.set({
			devices: {
				'osm:1': { id: 1, serverId: 'osm', status: 'online', lastUpdate: new Date().toISOString() }
			},
			positions: {},
			events: []
		});
		await tick();
		expect(row(container, 'osm:1').textContent).toMatch(/online|just now|\bago\b|now/i);
		expect(row(container, 'trc:1').textContent).not.toMatch(/online/i);
	});
});
