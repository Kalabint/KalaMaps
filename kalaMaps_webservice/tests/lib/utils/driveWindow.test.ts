import { describe, it, expect } from 'vitest';
import { drivesInWindow, routeAnalysisLinked } from '$lib/utils/driveWindow';

const drive = (startedAt: number, endedAt: number) => ({ startedAt, endedAt });
const feed = (drives: ReturnType<typeof drive>[], done = true, err: string | null = null) => ({
	drives,
	done,
	err
});

describe('drivesInWindow', () => {
	it('is unknown without a feed, while not done and not reached, and on error', () => {
		expect(drivesInWindow(undefined, 100, 200)).toBeNull();
		expect(drivesInWindow(feed([], false), 100, 200)).toBeNull();
		expect(drivesInWindow(feed([drive(150, 180)], false), 100, 200)).toBeNull();
		expect(drivesInWindow(feed([], true, 'HTTP 500'), 100, 200)).toBeNull();
	});
	it('is zero for a finished empty list, and counts overlaps', () => {
		expect(drivesInWindow(feed([]), 100, 200)).toBe(0);
		expect(drivesInWindow(feed([drive(150, 180)]), 100, 200)).toBe(1);
		expect(drivesInWindow(feed([drive(10, 50), drive(150, 180)]), 100, 200)).toBe(1);
	});
	it('is known once the list reaches back to the window start', () => {
		expect(drivesInWindow(feed([drive(150, 180), drive(90, 120)], false), 100, 200)).toBe(2);
		expect(drivesInWindow(feed([drive(100, 180)], false), 100, 200)).toBe(1);
	});
	it('knows two in the window before the list is done', () => {
		expect(drivesInWindow(feed([drive(170, 190), drive(120, 140)], false), 100, 200)).toBe(2);
	});
});

describe('routeAnalysisLinked', () => {
	const base = { range: false, playWindows: 1 };
	it('is off while the drive count is unknown', () => {
		expect(routeAnalysisLinked({ ...base, drives: null })).toBe(false);
	});
	it('is on for 0 or 1 drive', () => {
		expect(routeAnalysisLinked({ ...base, drives: 0 })).toBe(true);
		expect(routeAnalysisLinked({ ...base, drives: 1 })).toBe(true);
	});
	it('is off for 2 drives, a loaded range or several play windows', () => {
		expect(routeAnalysisLinked({ ...base, drives: 2 })).toBe(false);
		expect(routeAnalysisLinked({ ...base, range: true, drives: 1 })).toBe(false);
		expect(routeAnalysisLinked({ ...base, playWindows: 2, drives: 1 })).toBe(false);
	});
});
