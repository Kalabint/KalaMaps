import { describe, expect, it } from 'vitest';
import { windowChoice } from './coverageWindowLabel';

describe('windowChoice', () => {
	it('shows the device own days when it is a window that differs from the global one', () => {
		expect(windowChoice('window', 365, 180)).toEqual({
			label: 'Last 365 days',
			title: 'Switch to the last 180 days'
		});
	});
	it('matches the global length: plain title', () => {
		const c = windowChoice('window', 180, 180);
		expect(c.label).toBe('Last 180 days');
		expect(c.title).toBe('Load the last 180 days and keep it at that');
	});
	it('inactive segment keeps the global N whatever the device stores', () => {
		for (const cov of ['all', 'disabled']) {
			expect(windowChoice(cov, 365, 180).label).toBe('Last 180 days');
			expect(windowChoice(cov, null, 180).title).toBe('Load the last 180 days and keep it at that');
		}
	});
	it('window without stored days falls back to global', () => {
		expect(windowChoice('window', null, 90).label).toBe('Last 90 days');
	});
});
