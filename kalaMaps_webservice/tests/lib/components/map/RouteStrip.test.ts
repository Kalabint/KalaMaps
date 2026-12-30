import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/svelte';
import RouteStrip from '$lib/components/map/RouteStrip.svelte';

const fly = {
	trail: [
		{ km: 0, kmh: 40, t: 0, lon: 20, lat: 10 },
		{ km: 0.2, kmh: 62, t: 12_000, lon: 20, lat: 10.0018 }
	],
	positionKm: 0.2,
	speedKmh: 62,
	edges: [],
	positions: [],
	error: null
};

describe('RouteStrip', () => {
	it('draws the own line and the speed, without an age for a drive that is not live', () => {
		const { container } = render(RouteStrip, { fly });
		expect(container.querySelector('.own')).not.toBeNull();
		expect(container.querySelector('.speed')!.textContent).toBe('62');
		expect(container.querySelector('.lag')).toBeNull();
		expect(container.querySelectorAll('a')).toHaveLength(0);
	});

	it('shows the age and the links it is handed', () => {
		const links = [{ href: '/a', name: 'A', icon: 'route' }];
		const { container } = render(RouteStrip, { fly, lagS: 30, links });
		expect(container.querySelector('.lag')!.textContent).toBe('30 s old');
		expect(container.querySelector('a')!.getAttribute('href')).toBe('/a');
	});

	it('says since when a device is silent, and waits only where there is no fix', () => {
		const silentSince = new Date(2026, 11, 28, 13, 13).getTime();
		const { container } = render(RouteStrip, { fly, silentSince });
		expect(container.querySelector('.muted')!.textContent).toBe('last fix 28.12.2026 13:13');
		expect(container.querySelector('svg')).toBeNull();
		const none = render(RouteStrip, { fly: { ...fly, trail: [] } });
		expect(none.container.querySelector('.muted')!.textContent).toBe('waiting for the first fix');
	});
});
