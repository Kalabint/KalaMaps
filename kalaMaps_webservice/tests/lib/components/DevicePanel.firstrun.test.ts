import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { readable } from 'svelte/store';

let isAdmin = true;
vi.mock('$app/stores', () => ({
	page: {
		subscribe: (fn: (v: unknown) => void) =>
			readable({ data: { user: { isAdmin }, serverNames: {} }, url: new URL('http://x/map') }).subscribe(fn)
	},
	navigating: readable(null),
	updated: readable(false)
}));

import DevicePanel from '$lib/components/map/DevicePanel.svelte';
import { LiveData } from '$lib/stores/shared';

const props = { t_start: new Date(0), t_end: new Date(1), devices: [] };

beforeEach(() => {
	Element.prototype.scrollIntoView = vi.fn();
	LiveData.set({ devices: {}, positions: {}, events: [] });
});

describe('DevicePanel first run', () => {
	it('admin gets Connect Traccar and Add a phone', () => {
		isAdmin = true;
		const { getByText } = render(DevicePanel, props);
		expect(getByText('No devices yet.')).toBeInTheDocument();
		expect(getByText('Connect Traccar')).toHaveAttribute('href', '/settings/connections?guide=1');
		expect(getByText('Add a phone')).toHaveAttribute('href', '/settings/connections?guide=phone');
	});

	it('non-admin gets the administrator text and no links', () => {
		isAdmin = false;
		const { getByText, queryByText } = render(DevicePanel, props);
		expect(getByText('An administrator has to connect Traccar or add a phone.')).toBeInTheDocument();
		expect(queryByText('Add a phone')).toBeNull();
	});
});
