/**
 * The per-device list must contain EVERY device the user can see.
 *
 * A version of the page filtered the list to devices with distance or an
 * active day. That dropped devices while the header still said
 * the full count, so the count and the list disagreed and a dropped device was
 * indistinguishable from one that does not exist. The rule lives here as a
 * test because the failure is silent: no error, just a shorter list.
 */
import { describe, it, expect } from 'vitest';

/** The shape deviceTotals is built from: rows plus the day's labels. */
interface Row {
	key: string;
	byDay: { day: string; distanceM: number }[];
}

/**
 * Window figures per device, matching the page's derived list. The window is
 * the COMPLETED days: today is partial and is never part of a week total.
 *
 * `selectable` is the set of device keys the PICKER offers (disabled devices
 * excluded). /api/pulse returns rows for disabled devices too, so the list must
 * be scoped to the picker's set or it shows devices the dropdown refuses to
 * name.
 *
 * This mirrors the page's `deviceTotals` projection on purpose — it is the
 * rule under test, expressed where it can be asserted. Keep the two in step.
 */
export function deviceWindowFigures(
	rows: Row[],
	dayLabels: readonly string[],
	todayLabel: string,
	selectable?: ReadonlySet<string>
): { key: string; km: number; active: number }[] {
	const closed = dayLabels.filter((d) => d !== todayLabel);
	return rows
		.filter((r) => !selectable || selectable.has(r.key))
		.map((r) => {
		const byDay = new Map(r.byDay.map((c) => [c.day, c]));
		const m = (d: string) => byDay.get(d)?.distanceM ?? 0;
		return {
			key: r.key,
			km: closed.reduce((a, d) => a + m(d), 0) / 1000,
			active: closed.filter((d) => m(d) > 0).length
		};
	});
}

describe('device window figures', () => {
	const days = ['2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24', '2026-09-25', '2026-09-26', '2026-09-27'];

	it('keeps a device that reported nothing in the window', () => {
		// The regression: this row was filtered out, so the device vanished from
		// the list while the header still counted it.
		const rows: Row[] = [
			{ key: 's:1', byDay: [] },
			{ key: 's:2', byDay: [{ day: '2026-09-24', distanceM: 5000 }] }
		];
		const figures = deviceWindowFigures(rows, days, '2026-09-27');
		expect(figures).toHaveLength(2);
		expect(figures.map((f) => f.key)).toEqual(['s:1', 's:2']);
	});

	it('reports a silent device as 0 km and 0 active days, not as missing', () => {
		const [fig] = deviceWindowFigures([{ key: 's:1', byDay: [] }], days, '2026-09-27');
		expect(fig.km).toBe(0);
		expect(fig.active).toBe(0);
	});

	it('excludes today from the window totals', () => {
		// Today is partial; counting it would make the week total drift through
		// the day and disagree with the "last N full days" label.
		const rows: Row[] = [
			{ key: 's:1', byDay: [{ day: '2026-09-26', distanceM: 4000 }, { day: '2026-09-27', distanceM: 9000 }] }
		];
		const [fig] = deviceWindowFigures(rows, days, '2026-09-27');
		expect(fig.km).toBe(4);
	});

	it('counts a day with movement once regardless of its distance', () => {
		const rows: Row[] = [
			{
				key: 's:1',
				byDay: [{ day: '2026-09-24', distanceM: 120 }, { day: '2026-09-25', distanceM: 3400 }]
			}
		];
		const [fig] = deviceWindowFigures(rows, days, '2026-09-27');
		expect(fig.active).toBe(2);
		expect(fig.km).toBeCloseTo(3.52, 5);
	});

	it('excludes a device the picker will not offer', () => {
		// Two test devices are disabled but still return pulse rows. If the
		// list ignores the picker's set, it shows devices the dropdown hides.
		const rows: Row[] = [
			{ key: 's:1', byDay: [{ day: '2026-09-24', distanceM: 5000 }] },
			{ key: 's:21', byDay: [{ day: '2026-09-24', distanceM: 100 }] }
		];
		const figures = deviceWindowFigures(rows, days, '2026-09-27', new Set(['s:1']));
		expect(figures.map((f) => f.key)).toEqual(['s:1']);
	});
});
