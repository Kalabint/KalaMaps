import { describe, it, expect } from 'vitest';
import {
	DEFAULT_SPEED_MARKS,
	isSpeedMarks,
	parseSpeedMarks,
	speedMarkLines
} from '$lib/shared/speedMarks';
import { getSettingSchema, validateSettingValue } from '$lib/server/config/keys';
import { USER_PREFS_GUARDS, normalizeUserPrefs } from '$lib/userPrefs';

describe('parseSpeedMarks', () => {
	it('sorts and drops doubles', () => {
		expect(parseSpeedMarks(' 120, 50;80 50 ')).toEqual([50, 80, 120]);
	});

	it('reads an empty text as no marks', () => {
		expect(parseSpeedMarks('  ')).toEqual([]);
	});

	it.each(['4', '301', '50.5', '-30', 'fast', '10,20,30,40,50,60'])('refuses %s', (text) => {
		expect(parseSpeedMarks(text)).toBeNull();
	});

	it('takes the bounds and five numbers', () => {
		expect(parseSpeedMarks('5, 30, 50, 80, 300')).toEqual([5, 30, 50, 80, 300]);
	});
});

describe('the setting and the preference', () => {
	const schema = getSettingSchema('webservice.speed_marks_kmh')!;

	it('default to 50, 80 and 120 for everyone', () => {
		expect(parseSpeedMarks(schema.default)).toEqual(DEFAULT_SPEED_MARKS);
		expect(normalizeUserPrefs({}).speedMarks).toBeNull();
	});

	it('check the server value with the parser', () => {
		expect(validateSettingValue(schema, '')).toBeNull();
		expect(validateSettingValue(schema, '30, 60')).toBeNull();
		expect(validateSettingValue(schema, '30, 600')).toContain('300');
		expect(validateSettingValue(schema, [30])).toBe('Expected a string');
	});

	it('keep an own list only in the parsed form', () => {
		const ok = USER_PREFS_GUARDS.speedMarks;
		expect([null, [], [30, 60]].every((v) => ok(v))).toBe(true);
		expect([[60, 30], [30, 30], [4], [30.5], '30'].some((v) => ok(v))).toBe(false);
		expect(isSpeedMarks([10, 20, 30, 40, 50, 60])).toBe(false);
	});
});

describe('speedMarkLines', () => {
	const y = (v: number) => 100 - v / 2;

	it('keeps the marks inside the axis', () => {
		expect(speedMarkLines([30, 50, 80, 120], 30, 120, y).map((l) => l.kmh)).toEqual([50, 80]);
	});

	it('leaves out a number that would touch the one above', () => {
		const lines = speedMarkLines([40, 50, 80], 0, 100, y);
		expect(lines.map((l) => [l.kmh, l.numbered])).toEqual([
			[40, false],
			[50, true],
			[80, true]
		]);
	});
});
