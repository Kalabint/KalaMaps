import { describe, it, expect } from 'vitest';
import { rowsBetween, summarizeDrives, type SummaryDrive } from '$lib/utils/driveSummary';

const drive = (o: Partial<SummaryDrive> = {}): SummaryDrive => ({
	startedAt: 0,
	endedAt: 0,
	durationS: null,
	distanceM: null,
	maxKmh: null,
	...o
});

describe('rowsBetween: the rows a Shift-click spans', () => {
	const rows = [drive({ startedAt: 30 }), drive({ startedAt: 20 }), drive({ startedAt: 10 })];
	it('takes both ends, in list order, clicking downwards', () => {
		expect(rowsBetween(rows, 30, 10)?.map((r) => r.startedAt)).toEqual([30, 20, 10]);
	});
	it('takes both ends, in list order, clicking upwards', () => {
		expect(rowsBetween(rows, 10, 30)?.map((r) => r.startedAt)).toEqual([30, 20, 10]);
	});
	it('is the one row when both ends are the same', () => {
		expect(rowsBetween(rows, 20, 20)?.map((r) => r.startedAt)).toEqual([20]);
	});
	it('is null when the list holds neither end, for the caller to fall back', () => {
		expect(rowsBetween(rows, 99, 10)).toBeNull();
		expect(rowsBetween(rows, 30, 99)).toBeNull();
	});
});

describe('summarizeDrives: an empty selection', () => {
	it('has no summary at all, rather than zeros', () => {
		expect(summarizeDrives([])).toBeNull();
	});
});

describe('summarizeDrives: one drive', () => {
	it('still gets a summary, of that drive alone', () => {
		const s = summarizeDrives([
			drive({ startedAt: 1000, endedAt: 2000, durationS: 600, distanceM: 3000, maxKmh: 40 })
		]);
		expect(s).toEqual({
			n: 1,
			m: 3000,
			s: 600,
			movingS: null,
			avgKmh: 18,
			topKmh: 40,
			firstStart: 1000,
			lastEnd: 2000
		});
	});
});

describe('summarizeDrives: several drives', () => {
	const list = [
		drive({ startedAt: 5000, endedAt: 6000, durationS: 300, distanceM: 2000, maxKmh: 90 }),
		drive({ startedAt: 1000, endedAt: 3000, durationS: 900, distanceM: 5000, maxKmh: 30 }),
		drive({ startedAt: 3000, endedAt: 5000, durationS: 600, distanceM: 3000, movingS: 400 })
	];
	it('counts them and sums distance and duration', () => {
		const s = summarizeDrives(list);
		expect(s!.n).toBe(3);
		expect(s!.m).toBe(10_000);
		expect(s!.s).toBe(1800);
	});
	it('averages over the totals, not the per-drive averages', () => {
		// 10 km over 30 min = 20 km/h; the per-drive averages (24, 20, 5) mean 16.
		expect(summarizeDrives(list)!.avgKmh).toBe(20);
	});
	it('takes the top speed as the highest maximum', () => {
		expect(summarizeDrives(list)!.topKmh).toBe(90);
	});
	it('spans from the earliest start to the latest end', () => {
		const s = summarizeDrives(list)!;
		expect(s.firstStart).toBe(1000);
		expect(s.lastEnd).toBe(6000);
	});
	it('sums moving time only over the drives that carry it', () => {
		expect(summarizeDrives(list)!.movingS).toBe(400);
	});
});

describe('summarizeDrives: values a drive does not carry', () => {
	it('leaves them out instead of counting them as zero', () => {
		const s = summarizeDrives([
			drive({ startedAt: 0, endedAt: 1000, durationS: 500, distanceM: 1000, maxKmh: 20 }),
			// A drive with no duration and no distance: it counts, but adds nothing.
			drive({ startedAt: -500, endedAt: 1500 })
		]);
		expect(s!.n).toBe(2);
		expect(s!.m).toBe(1000);
		expect(s!.s).toBe(500);
		// The average is over the duration that exists, not diluted by the gap.
		expect(s!.avgKmh).toBe(7);
		expect(s!.topKmh).toBe(20);
	});
	it('has no average when no drive carries a duration', () => {
		const s = summarizeDrives([drive({ startedAt: 0, endedAt: 1 }), drive({ startedAt: 2, endedAt: 3 })]);
		expect(s!.avgKmh).toBeNull();
	});
	it('has no moving time when no drive carries it', () => {
		expect(summarizeDrives([drive({ durationS: 60, distanceM: 100 })])!.movingS).toBeNull();
	});
	it('sums a carried zero as zero, not as missing', () => {
		expect(summarizeDrives([drive({ movingS: 0 })])!.movingS).toBe(0);
	});
	it('has no top speed when no drive carries a maximum', () => {
		expect(summarizeDrives([drive({ distanceM: 100 })])!.topKmh).toBeNull();
	});
	it('treats a non-finite figure as not carried', () => {
		const s = summarizeDrives([
			drive({ durationS: 600, distanceM: 1000, maxKmh: 50 }),
			drive({ durationS: NaN, distanceM: Infinity, maxKmh: NaN })
		]);
		expect(s!.m).toBe(1000);
		expect(s!.s).toBe(600);
		expect(s!.topKmh).toBe(50);
	});
});