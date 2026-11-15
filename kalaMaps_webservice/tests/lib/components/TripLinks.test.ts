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
import { tripHref } from '$lib/utils/urlState';

const page = pageStore as unknown as Writable<{ url: URL }>;

const TRIP = {
	serverId: 'a1b2',
	deviceId: 30,
	from: Date.parse('2026-11-14T07:12:03Z'),
	to: Date.parse('2026-11-14T08:27:41Z')
};
const PAGES: [string, string, string][] = [
	['/map', 'Open on the map', 'map'],
	['/statistics/drives', 'Open in Drives', 'directions_car'],
	['/trip-replay', 'Replay this drive', 'play_circle'],
	['/statistics/route-analysis', 'Route analysis for this drive', 'route']
];

describe('TripLinks', () => {
	it.each(PAGES)('on %s lists the other three pages, not its own', (path) => {
		page.set({ url: new URL(`http://km.test${path}?device=a1b2:30`) });
		const { container } = render(TripLinks, { trip: TRIP });
		const links = [...container.querySelectorAll('a')].map((a) => ({
			href: a.getAttribute('href'),
			title: a.getAttribute('title'),
			aria: a.getAttribute('aria-label'),
			icon: a.querySelector('.material-icons')?.textContent,
			text: a.textContent?.trim()
		}));
		// Icon-only: the icon name is the whole text; the page is named by title and aria-label.
		expect(links).toEqual(
			PAGES.filter(([p]) => p !== path).map(([p, label, icon]) => ({
				href: tripHref(p, TRIP),
				title: label,
				aria: label,
				icon,
				text: icon
			}))
		);
	});
});
