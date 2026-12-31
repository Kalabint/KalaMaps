import { describe, expect, it } from 'vitest';
import { arrivalText } from '../../../src/lib/share/labels';

const NOW = new Date(2026, 0, 5, 12, 0).getTime();

describe('the arrival a live link says', () => {
	it('gives a time only while more than a minute is left', () => {
		expect(arrivalText(NOW + 5 * 60_000, NOW)).toBe('arrives about 12:05');
		expect(arrivalText(NOW + 40_000, NOW)).toBe('arriving');
		expect(arrivalText(NOW - 30_000, NOW)).toBe('arriving');
	});

	it('says nothing of an estimate long over, and arrived at the place', () => {
		expect(arrivalText(NOW - 5 * 60_000, NOW)).toBe('');
		expect(arrivalText(null, NOW)).toBe('arrived');
	});
});
