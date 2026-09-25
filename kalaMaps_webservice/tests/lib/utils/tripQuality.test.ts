import { describe, it, expect } from 'vitest';
import { qualityWarnings, type TripQuality } from '$lib/utils/tripQuality';

// The /extent answers for five recorded trips of two devices.
const clean: TripQuality = {
	fixes: 19541,
	gaps: 6,
	gapS: 928,
	gapShare: 0.036,
	longestGapS: 401,
	scatterP90M: 1.28,
	offsetP50M: 2.3,
	offsetP90M: 6.3
};
const jittery: TripQuality = {
	fixes: 1995,
	gaps: 10,
	gapS: 1727,
	gapShare: 0.443,
	longestGapS: 505,
	scatterP90M: 6.42,
	offsetP50M: 6.9,
	offsetP90M: 14.6
};
const gpsLoss: TripQuality = {
	fixes: 3921,
	gaps: 8,
	gapS: 1009,
	gapShare: 0.365,
	longestGapS: 394,
	scatterP90M: 0.93,
	offsetP50M: 6.2,
	offsetP90M: 13.5
};
describe('qualityWarnings', () => {
	it('says nothing about a clean trip', () => {
		expect(qualityWarnings(clean)).toEqual([]);
		expect(qualityWarnings(null)).toEqual([]);
	});

	it('flags jitter and gaps', () => {
		const w = qualityWarnings(jittery);
		expect(w.some((l) => l.startsWith('Jittery positions (p90 6.4 m'))).toBe(true);
		expect(w.some((l) => l.startsWith('No fixes over 44 %'))).toBe(true);
	});

	it('flags lost signal without calling it jitter', () => {
		const w = qualityWarnings(gpsLoss);
		expect(w.some((l) => l.includes('longest 7 min'))).toBe(true);
		expect(w.some((l) => l.startsWith('Jittery'))).toBe(false);
		expect(w.some((l) => l.startsWith('Off the known corridor (median 6.2 m'))).toBe(true);
	});
});
