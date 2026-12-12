import { describe, expect, it } from 'vitest';
import { shouldSetCoverage, windowChoice } from './coverageWindowLabel';

describe('windowChoice', () => {
	it('shows the device own days when it is a window that differs from the global one', () => {
		expect(windowChoice('window', 365, 180)).toEqual({
			label: 'Last 365 days',
			title: 'This device keeps the last 365 days'
		});
	});
	it('active window at the global length says what it keeps', () => {
		const c = windowChoice('window', 180, 180);
		expect(c.label).toBe('Last 180 days');
		expect(c.title).toBe('This device keeps the last 180 days');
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

describe('shouldSetCoverage', () => {
	it('ignores a click on the active segment', () => {
		for (const m of ['all', 'window', 'disabled']) expect(shouldSetCoverage(m, m)).toBe(false);
	});
	it('sets coverage from an inactive segment', () => {
		expect(shouldSetCoverage('window', 'all')).toBe(true);
		expect(shouldSetCoverage('all', 'window')).toBe(true);
		expect(shouldSetCoverage('disabled', 'window')).toBe(true);
	});
});
