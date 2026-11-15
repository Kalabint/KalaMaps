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
const PAGES: [string, string][] = [
	['/map', 'Map'],
	['/statistics/drives', 'Drives'],
	['/trip-replay', 'Replay'],
	['/statistics/route-analysis', 'Route analysis']
];
const ICONS = ['map', 'directions_car', 'play_circle', 'route'];

describe('TripLinks', () => {
	it.each(PAGES)('on %s lists the other three pages, not its own', (path) => {
		page.set({ url: new URL(`http://km.test${path}?device=a1b2:30`) });
		const { container } = render(TripLinks, { trip: TRIP });
		const anchors = [...container.querySelectorAll('a')];
		const links = anchors.map((a) => [a.getAttribute('href'), a.textContent?.slice(a.querySelector('.material-icons')?.textContent?.length ?? 0)]);
		// Each link leads with its Material icon.
		PAGES.forEach(([p], i) => {
			if (p === path) return;
			const a = anchors.find((x) => x.getAttribute('href') === tripHref(p, TRIP));
			expect(a?.querySelector('.material-icons')?.textContent).toBe(ICONS[i]);
		});
		expect(links).toEqual(
			PAGES.filter(([p]) => p !== path).map(([p, label]) => [tripHref(p, TRIP), label])
		);
	});
});
