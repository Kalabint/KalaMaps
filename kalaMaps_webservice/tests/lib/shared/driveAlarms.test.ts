import { describe, it, expect } from 'vitest';
import {
	alarmCounts,
	driveAlarms,
	nextAlarm,
	type AlarmFix,
	type DriveAlarm
} from '$lib/shared/driveAlarms';

const T0 = Date.parse('2026-01-02T10:00:00Z');
const fix = (s: number, alarm: string | null = null, kmh: number | null = 50): AlarmFix => ({
	t: T0 + s * 1000,
	alarm,
	kmh,
	lat: 10 + s / 1000,
	lon: 20
});
const at = (a: DriveAlarm[]) => a.map((x) => [(x.t - T0) / 1000, x.alarm]);

describe('driveAlarms', () => {
	it('a run of successive fixes is one, at its first; a fix without it ends the run', () => {
		const out = driveAlarms(
			[
				fix(0),
				fix(1, 'hardBraking', 61),
				fix(2, 'hardBraking', 40),
				fix(3),
				fix(4, 'hardBraking')
			],
			[]
		);
		expect(at(out)).toEqual([
			[1, 'hardBraking'],
			[4, 'hardBraking']
		]);
		expect(out[0]).toMatchObject({ kmh: 61, lat: 10.001, lon: 20 });
		expect(out[0].noted).toBeUndefined();
	});

	it('takes any name, several joined by commas, each running on its own', () => {
		const out = driveAlarms(
			[fix(0, 'hardBraking,sos'), fix(1, 'sos'), fix(2, 'somethingElse')],
			[]
		);
		expect(at(out)).toEqual([
			[0, 'hardBraking'],
			[0, 'sos'],
			[2, 'somethingElse']
		]);
	});

	it('a silence ends a run', () => {
		expect(driveAlarms([fix(0, 'sos'), fix(3600, 'sos')], [])).toHaveLength(2);
	});

	it('two rows of one instant are one fix, with the alarm of either', () => {
		expect(at(driveAlarms([fix(0), fix(0, 'sos'), fix(1, 'sos')], []))).toEqual([[0, 'sos']]);
	});

	it('a note is read between the fixes around it', () => {
		const [a] = driveAlarms(
			[fix(0, null, 40), fix(10, null, 80)],
			[{ t: T0 + 2500, alarm: 'hardCornering' }]
		);
		expect(a).toMatchObject({ alarm: 'hardCornering', kmh: 50, noted: true, lon: 20 });
		expect(a.lat).toBeCloseTo(10.0025, 6);
	});

	it('knows no speed or place for a note without fixes around it, and none of a missing speed', () => {
		const note = [{ t: T0 + 5000, alarm: 'sos' }];
		const unknown = { kmh: null, lat: null, lon: null };
		expect(driveAlarms([fix(10)], note)[0]).toMatchObject(unknown);
		expect(driveAlarms([fix(0), fix(3600)], note)[0]).toMatchObject(unknown);
		expect(driveAlarms([fix(0, null, null), fix(10)], note)[0].kmh).toBeNull();
	});

	it('a note and the fix it stands beside are one', () => {
		const out = driveAlarms([fix(0), fix(6, 'sos')], [{ t: T0 + 5000, alarm: 'sos' }]);
		expect(at(out)).toEqual([[5, 'sos']]);
	});

	it('nothing without an alarm', () => {
		expect(driveAlarms([fix(0), fix(1)], [])).toEqual([]);
	});
});

describe('the alarm line', () => {
	const all = driveAlarms(
		[fix(0, 'hardBraking'), fix(1), fix(2, 'hardCornering'), fix(3, 'hardBraking')],
		[]
	);

	it('counts each name', () => {
		expect(alarmCounts(all)).toEqual([
			['hardBraking', 2],
			['hardCornering', 1]
		]);
	});

	it('steps to the next of a name and round again', () => {
		const first = nextAlarm(all, 'hardBraking', null)!;
		const second = nextAlarm(all, 'hardBraking', first.t)!;
		expect([first.t, second.t]).toEqual([T0, T0 + 3000]);
		expect(nextAlarm(all, 'hardBraking', second.t)).toBe(first);
	});
});
