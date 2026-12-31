import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import DatePanel from '$lib/components/map/DatePanel.svelte';
import { matchPreset, PRESETS } from '$lib/utils/trackRangePreset';

afterEach(cleanup);

describe('a step of the date panel', () => {
	it('takes a whole month to the whole month before, from a shorter one too', async () => {
		let start = new Date(2026, 10, 1);
		let end = new Date(2026, 10, 30, 23, 59, 59, 999);
		const view = render(DatePanel, {
			props: {
				get t_start() {
					return start;
				},
				set t_start(v) {
					start = v;
				},
				get t_end() {
					return end;
				},
				set t_end(v) {
					end = v;
				}
			}
		});
		await fireEvent.click(view.getByRole('button', { name: 'Shift Month backward' }));
		flushSync();
		expect([start, end]).toEqual([new Date(2026, 9, 1), new Date(2026, 9, 31, 23, 59, 59, 999)]);
	});
});

describe('the year preset', () => {
	it('is the last 365 days, and marks a range that is that', () => {
		const now = new Date(2026, 11, 31, 12);
		const [start, end] = PRESETS.find((p) => p.key === '365d')!.range(now);
		expect(matchPreset(start, end, now)).toBe('365d');
		expect((end.getTime() - start.getTime()) / 86_400_000).toBeCloseTo(365, 0);
	});
});
