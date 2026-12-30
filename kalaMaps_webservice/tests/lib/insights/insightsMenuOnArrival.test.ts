import { beforeEach, describe, expect, it } from 'vitest';
import { rememberInsightsTool, insightsMenuOnArrival } from '$lib/components/insights/tools';

const DEVICES = [{ serverId: 'a1b2', id: 30 }];
const WINDOW = 'from=2026-11-14T07:12:03Z&to=2026-11-14T08:27:41Z';
const menu = (query: string) =>
	insightsMenuOnArrival(new URL(`http://km.test/statistics/route-analysis${query}`), DEVICES);

describe('insightsMenuOnArrival', () => {
	beforeEach(() => localStorage.clear());

	it('opens the menu on a plain arrival with no last tool', () => {
		expect(menu('')).toBe(true);
	});

	it('takes the camera, the period and the device source as nothing to show', () => {
		expect(menu('?longitude=8.5&latitude=47.3&zoom=12')).toBe(true);
		expect(menu('?src=device&period=2025-11-14T00:00:00Z/2026-11-14T00:00:00Z')).toBe(true);
	});

	it('stays closed when the address names a device, a drive or a route', () => {
		expect(menu('?device=a1b2%3A30')).toBe(false);
		expect(menu(`?device=a1b2%3A30&${WINDOW}`)).toBe(false);
		expect(menu('?src=route')).toBe(false);
	});

	it('opens for a device the viewer may not see, which shows nothing', () => {
		expect(menu(`?device=a1b2%3A99&${WINDOW}`)).toBe(true);
	});

	it('stays closed once a tool is remembered', () => {
		rememberInsightsTool('/statistics/live-delta');
		expect(menu('')).toBe(false);
	});
});
