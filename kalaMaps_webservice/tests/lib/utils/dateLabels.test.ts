import { describe, it, expect } from 'vitest';
import { clockAt, clockSecAt } from '$lib/utils/dateLabels';

describe('clock times', () => {
	it('are 24 h, midnight as 00, whatever the language', () => {
		const night = new Date(2026, 0, 2, 0, 5, 7).getTime();
		const evening = new Date(2026, 0, 2, 17, 17, 20).getTime();
		expect([clockAt(night), clockAt(evening)]).toEqual(['00:05', '17:17']);
		expect([clockSecAt(night), clockSecAt(evening)]).toEqual(['00:05:07', '17:17:20']);
	});
});
