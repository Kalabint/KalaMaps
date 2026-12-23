import { describe, it, expect } from 'vitest';
import { RPM_DIAL_START, rpmDialStep, type RpmDial } from '$lib/utils/rpmDial';

type Row = [seconds: number, rpm: number | null, ignition?: boolean | null];

/** Feed rows in order; each result is the reading on the dial, or null while hidden. */
function feed(rows: Row[], live = true) {
	let dial: RpmDial = RPM_DIAL_START;
	return rows.map(([s, rpm, ignition = null]) => {
		dial = rpmDialStep(dial, { t: s * 1000, rpm, ignition }, live);
		return dial.show ? dial.rpm : null;
	});
}

describe('rpmDialStep', () => {
	it('shows rpm sent without an ignition, one row per second', () => {
		expect(
			feed([
				[0, 800],
				[1, 900],
				[2, null],
				[3, 1000]
			])
		).toEqual([800, 900, 900, 1000]);
	});

	it('stays through every tenth of a second, rows without rpm and zeros among them', () => {
		const rows: Row[] = Array.from({ length: 300 }, (_, i) => [
			i / 10,
			i % 3 === 1 ? null : i % 7 === 3 ? 0 : 1500
		]);
		expect(feed(rows).every((v) => v !== null)).toBe(true);
	});

	it('keeps the last reading across a single row without rpm, with the ignition on too', () => {
		for (const ignition of [null, true]) {
			expect(
				feed([
					[0, 800, ignition],
					[1, null, ignition],
					[2, 850, ignition]
				])
			).toEqual([800, 800, 850]);
		}
	});

	it('draws a single 0 as 0, and holds that 0', () => {
		expect(
			feed([
				[0, 800],
				[1, 0],
				[2, null],
				[3, 700]
			])
		).toEqual([800, 0, 0, 700]);
	});

	it('does not show for 0 rpm alone without an ignition', () => {
		expect(
			feed([
				[0, 0],
				[1, null]
			])
		).toEqual([null, null]);
	});

	it('holds for 10 s of fix time after the last running row and hides beyond', () => {
		expect(
			feed([
				[0, 800],
				[5, 0],
				[10, 0],
				[11, 0],
				[12, 0]
			])
		).toEqual([800, 0, 0, null, null]);
		expect(
			feed([
				[0, 800],
				[11, null]
			])
		).toEqual([800, null]);
	});

	it('hides at once with the ignition off and holds nothing over', () => {
		expect(
			feed([
				[0, 800, true],
				[1, 800, false],
				[2, null],
				[3, 0]
			])
		).toEqual([800, null, null, null]);
	});

	it('shows 0 rpm with the ignition on for a minute, as an electric car sends it', () => {
		const rows: Row[] = Array.from({ length: 61 }, (_, i) => [i, 0, true]);
		expect(feed(rows).every((v) => v === 0)).toBe(true);
	});

	it('ignores a late row live', () => {
		expect(
			feed([
				[20, 800],
				[19, 3000, false],
				[2, 100],
				[21, null]
			])
		).toEqual([800, 800, 800, 800]);
	});

	it('follows a replay back, holding near by and starting anew far away', () => {
		expect(
			feed(
				[
					[100, 800],
					[95, null],
					[94, 900]
				],
				false
			)
		).toEqual([800, 800, 900]);
		// far back nothing is held, and coming back does not revive what was
		expect(
			feed(
				[
					[100, 800],
					[20, null],
					[99, null]
				],
				false
			)
		).toEqual([800, null, null]);
	});
});
