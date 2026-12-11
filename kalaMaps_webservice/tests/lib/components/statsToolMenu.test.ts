import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { readable } from 'svelte/store';

const pageData = vi.hoisted(() => ({
	value: { user: { isAdmin: false }, authorizedDevices: [] as unknown[] }
}));
vi.mock('$app/stores', () => ({
	page: { subscribe: (fn: (v: unknown) => void) => readable({ data: pageData.value }).subscribe(fn) }
}));

import StatsToolMenu from '../../../src/lib/components/stats/StatsToolMenu.svelte';

const names = (c: HTMLElement) =>
	[...c.querySelectorAll('.tool-row .name')].map((e) => e.textContent?.trim());

describe('StatsToolMenu', () => {
	it('lists only the per-device tools for an account with no device grant', () => {
		pageData.value = { user: { isAdmin: false }, authorizedDevices: [] };
		const { container } = render(StatsToolMenu, { current: '/statistics' });
		expect(names(container)).toEqual(['Pulse', 'Drives']);
	});

	it('lists every tool once the account has a device, or is an admin', () => {
		pageData.value = { user: { isAdmin: false }, authorizedDevices: [{ id: 1 }] };
		expect(names(render(StatsToolMenu, { current: '/statistics' }).container)).toHaveLength(4);
		pageData.value = { user: { isAdmin: true }, authorizedDevices: [] };
		expect(names(render(StatsToolMenu, { current: '/statistics' }).container)).toHaveLength(4);
	});
});
