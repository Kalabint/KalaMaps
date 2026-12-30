import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { readable } from 'svelte/store';

const pageData = vi.hoisted(() => ({
	value: { user: { isAdmin: false }, authorizedDevices: [] as unknown[] }
}));
vi.mock('$app/stores', () => ({
	page: { subscribe: (fn: (v: unknown) => void) => readable({ data: pageData.value }).subscribe(fn) }
}));

import InsightsToolMenu from '../../../src/lib/components/insights/InsightsToolMenu.svelte';

const names = (c: HTMLElement) =>
	[...c.querySelectorAll('.tool-row .name')].map((e) => e.textContent?.trim());

const OWN = ['Pulse', 'Drives', 'Review', 'Places'];
const ALL = [...OWN, 'Route analysis', 'Live delta'];

describe('InsightsToolMenu', () => {
	it('lists only the per-device tools for an account with no device grant', () => {
		pageData.value = { user: { isAdmin: false }, authorizedDevices: [] };
		const { container } = render(InsightsToolMenu, { current: '/statistics' });
		expect(names(container)).toEqual(OWN);
	});

	it('lists every tool once the account has a device, or is an admin', () => {
		pageData.value = { user: { isAdmin: false }, authorizedDevices: [{ id: 1 }] };
		expect(names(render(InsightsToolMenu, { current: '/statistics' }).container)).toEqual(ALL);
		pageData.value = { user: { isAdmin: true }, authorizedDevices: [] };
		expect(names(render(InsightsToolMenu, { current: '/statistics' }).container)).toEqual(ALL);
	});
});
