import { describe, expect, it } from 'vitest';
import {
	clockAt,
	clockSecAt,
	dateText,
	dayLabel,
	fullDate,
	longDay,
	minuteStamp,
	monthWord,
	shortDate,
	shortDay,
	shortWeekdayDate,
	stamp,
	weekdayDate,
	whenLabel,
	zoneClock
} from '$lib/utils/dateLabels';
import { dottedTime, laterToday, shareTime } from '$lib/share/labels';

/** Local, so the expected text holds in any zone. */
const AT = new Date(2026, 11, 18, 4, 53, 6).getTime();

describe('the forms of an instant', () => {
	it('writes dates day first, with leading zeros', () => {
		expect(dateText(AT)).toBe('18.12.2026');
		expect(dateText(new Date(2026, 0, 5))).toBe('05.01.2026');
		expect(shortDate(AT)).toBe('18.12.');
		expect(weekdayDate(AT)).toBe('Fri 18.12.2026');
		expect(shortWeekdayDate(AT)).toBe('Fri 18.12.');
	});

	it('writes timestamps with a 24 h clock, midnight as 00', () => {
		expect(stamp(AT)).toBe('18.12.2026 04:53:06');
		expect(minuteStamp(AT)).toBe('18.12.2026 04:53');
		expect(stamp(new Date(2026, 11, 18, 0, 0, 0))).toBe('18.12.2026 00:00:00');
		expect(minuteStamp(new Date(2026, 11, 18, 17, 30))).toBe('18.12.2026 17:30');
	});

	it('reads the instant in a named zone', () => {
		const at = Date.UTC(2026, 11, 31, 23, 30);
		expect(stamp(at, 'Asia/Tokyo')).toBe('01.01.2027 08:30:00');
		expect(zoneClock(at, 'UTC')).toBe('23:30');
		expect(weekdayDate(at, 'UTC')).toBe('Thu 31.12.2026');
	});
});

describe('the forms of a day label', () => {
	it('matches the forms of an instant, weekday and month in English', () => {
		expect(dayLabel('2026-12-18')).toBe('Fri');
		expect(shortDay('2026-12-05')).toBe('05.12.');
		expect(fullDate('2026-12-18')).toBe('18.12.2026');
		expect(longDay('2026-12-18')).toBe('Fri 18.12.2026');
		expect(monthWord('2026-12-18')).toBe('Dec');
		expect(monthWord('2026-12-18', { long: true, year: true })).toBe('December 2026');
	});
});

describe('a time that names its day once it is not today', () => {
	const clockOf = (s: string) => s.slice(s.indexOf(' ') + 1);

	it('says today, else the short date', () => {
		expect(whenLabel(AT, '2026-12-18')).toMatch(/^today 0?4:53/);
		expect(whenLabel(AT, '2026-12-19')).toBe(`18.12. ${clockOf(whenLabel(AT, '2026-12-18'))}`);
	});

	it('says it the same way on the share surfaces', () => {
		const clock = shareTime(AT, AT);
		expect(clock).toMatch(/^0?4:53/);
		expect(shareTime(AT, AT + 86_400_000)).toBe(`18.12. ${clock}`);
	});
});

describe('a time of day typed for a share', () => {
	const noon = new Date(2026, 11, 18, 12, 0).getTime();
	const five = new Date(2026, 11, 18, 17, 30).getTime();

	it('takes 24 h, with or without a separator', () => {
		for (const text of ['17:30', '17.30', '17,30', '1730']) expect(laterToday(text, noon)).toBe(five);
	});

	it('writes it with a dot, and leaves what is no time as typed', () => {
		for (const text of ['17:30', '17.30', '17,30', '1730']) expect(dottedTime(text)).toBe('17.30');
		expect(dottedTime('930')).toBe('09.30');
		for (const text of ['24:00', '5 pm', '']) expect(dottedTime(text)).toBe(text);
	});

	it('refuses what is no time of day', () => {
		for (const text of ['24:00', '12:60', '5 pm', '']) expect(laterToday(text, noon)).toBeNull();
	});
});

describe('clock times', () => {
	it('are 24 h, midnight as 00, whatever the language', () => {
		const night = new Date(2026, 0, 2, 0, 5, 7).getTime();
		const evening = new Date(2026, 0, 2, 17, 17, 20).getTime();
		expect([clockAt(night), clockAt(evening)]).toEqual(['00:05', '17:17']);
		expect([clockSecAt(night), clockSecAt(evening)]).toEqual(['00:05:07', '17:17:20']);
	});
});

describe('no instant yet', () => {
	it('is an empty text in every form, not an error and not "Invalid Date"', () => {
		for (const f of [dateText, shortDate, weekdayDate, shortWeekdayDate, minuteStamp, stamp]) {
			expect(f(NaN)).toBe('');
			expect(f(new Date(''))).toBe('');
			expect(f(undefined as unknown as number)).toBe('');
		}
		expect(zoneClock(NaN, 'UTC')).toBe('');
		expect(clockAt(NaN)).toBe('');
		expect(clockSecAt(NaN)).toBe('');
		expect(whenLabel(NaN, null)).toBe('');
		for (const f of [dayLabel, fullDate, shortDay, longDay, monthWord]) expect(f('')).toBe('');
	});
});
