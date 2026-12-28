import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import type { Writable } from 'svelte/store';

// TripLinks leaves out the page it is on, which it reads from $page.
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return { page: writable({ url: new URL('http://km.test/map') }) };
});

import { page as pageStore } from '$app/stores';
import TripLinks from '$lib/components/TripLinks.svelte';
import { shareTarget } from '$lib/share/open';
import { get } from 'svelte/store';
import { tripHref } from '$lib/utils/urlState';

const page = pageStore as unknown as Writable<{ url: URL; data?: object }>;

const TRIP = {
	serverId: 'a1b2',
	deviceId: 30,
	from: Date.parse('2026-11-14T07:12:03Z'),
	to: Date.parse('2026-11-14T08:27:41Z')
};
const PAGES: [string, string, string, string][] = [
	['/map', 'Map', 'map', 'Open on the map'],
	['/statistics/drives', 'Drives', 'directions_car', 'Open in Drives'],
	['/trip-replay', 'Replay', 'play_circle', 'Replay this drive'],
	['/statistics/route-analysis', 'Route analysis', 'route', 'Route analysis for this drive']
];

describe('TripLinks', () => {
	it.each(PAGES)('on %s: four views in order, this one active, the others links', (path) => {
		page.set({ url: new URL(`http://km.test${path}?device=a1b2:30`), data: {} });
		const { container } = render(TripLinks, { trip: TRIP });
		const entries = [...container.querySelectorAll('[data-view]')];
		expect(entries.map((e) => e.getAttribute('data-view'))).toEqual(PAGES.map(([p]) => p));
		PAGES.forEach(([p, label, icon, hint], i) => {
			const e = entries[i];
			expect(e.querySelector('.material-icons')?.textContent).toBe(icon);
			expect(e.querySelector('.lbl')?.textContent).toBe(label);
			if (p === path) {
				expect(e.tagName).toBe('SPAN');
				expect(e.getAttribute('aria-current')).toBe('page');
				expect(e.getAttribute('href')).toBeNull();
			} else {
				expect(e.tagName).toBe('A');
				expect(e.getAttribute('aria-current')).toBeNull();
				expect(e.getAttribute('href')).toBe(tripHref(p, TRIP));
				expect(e.getAttribute('title')).toBe(hint);
				expect(e.getAttribute('aria-label')).toBe(hint);
			}
		});
		expect(container.querySelectorAll('[aria-current="page"]').length).toBe(1);
	});

	it('Route analysis is not a link for an account without stats access', () => {
		page.set({
			url: new URL('http://km.test/map?device=a1b2:30'),
			data: { user: { isAdmin: false }, authorizedDevices: [] }
		});
		const { container } = render(TripLinks, { trip: TRIP });
		const e = container.querySelector('[data-view="/statistics/route-analysis"]')!;
		expect(e.tagName).toBe('SPAN');
		expect(e.classList.contains('off')).toBe(true);
		expect(e.getAttribute('href')).toBeNull();
		expect(e.getAttribute('title')).toBe('Route analysis is not available for this account');
		expect(container.querySelector('[data-view="/trip-replay"]')?.tagName).toBe('A');
	});

	it('one Share button stands beside the strip and opens the sheet for this drive', () => {
		page.set({ url: new URL('http://km.test/map'), data: {} });
		const { container, getAllByRole } = render(TripLinks, { trip: TRIP });
		const [button, ...more] = getAllByRole('button');
		expect(more).toEqual([]);
		expect(button.textContent).toContain('Share');
		expect(container.querySelector('nav')!.contains(button)).toBe(false);
		button.click();
		const { serverId, deviceId, from, to } = TRIP;
		expect(get(shareTarget)).toEqual({ serverId, deviceId, drive: { from, to } });
		shareTarget.set(null);
	});

	it.each([
		['more than one drive', { trip: TRIP, routeAnalysis: false }],
		['a drive still loading', { trip: undefined }]
	])('Share is off for %s', (_, props) => {
		page.set({ url: new URL('http://km.test/trip-replay'), data: {} });
		const { getByRole } = render(TripLinks, props);
		expect(getByRole('button', { name: /Share/ })).toBeDisabled();
	});
});
