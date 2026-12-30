import { describe, expect, it } from 'vitest';
import { hasStatsAccess } from '../../../src/lib/shared/statsAccess';
import { visibleInsightsTools, INSIGHTS_TOOLS } from '../../../src/lib/components/insights/tools';

describe('hasStatsAccess', () => {
	it('admins always, others only with at least one authorised device', () => {
		expect(hasStatsAccess({ isAdmin: true }, [])).toBe(true);
		expect(hasStatsAccess({ isAdmin: false }, [{ id: 1 }])).toBe(true);
		expect(hasStatsAccess({ isAdmin: false }, [])).toBe(false);
		expect(hasStatsAccess({ isAdmin: false }, undefined)).toBe(false);
	});

	it('hides nothing where there is no session data (share view)', () => {
		expect(hasStatsAccess(undefined, undefined)).toBe(true);
	});
});

describe('visibleInsightsTools', () => {
	it('keeps the per-device tools and drops the fleet-wide ones without access', () => {
		const without = visibleInsightsTools(false).map((t) => t.href);
		expect(without).toEqual([
			'/statistics',
			'/statistics/drives',
			'/statistics/review',
			'/statistics/places'
		]);
		expect(visibleInsightsTools(true)).toEqual(INSIGHTS_TOOLS);
	});
});
