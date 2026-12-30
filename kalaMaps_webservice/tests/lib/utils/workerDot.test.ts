import { describe, expect, it } from 'vitest';
import { workerDotOf } from '$lib/utils/settingsPage';

describe('sidebar worker dot', () => {
	it('maps the ingestor health to green, orange and grey', () => {
		expect(workerDotOf({ alive: true, health: 'fresh' })).toBe('alive');
		expect(workerDotOf({ alive: true, health: 'behind' })).toBe('behind');
		expect(workerDotOf({ alive: true, health: 'idle' })).toBe('unknown');
	});
	it('is red for a dead heartbeat whatever the health', () => {
		for (const health of ['fresh', 'behind', 'idle', undefined] as const)
			expect(workerDotOf({ alive: false, health })).toBe('dead');
	});
	it('follows the heartbeat alone without a health', () => {
		expect(workerDotOf({ alive: true })).toBe('alive');
	});
});
