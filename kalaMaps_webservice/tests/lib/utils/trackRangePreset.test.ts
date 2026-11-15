import { describe, expect, it } from 'vitest';
import { subDays, subHours } from 'date-fns';
import { ALL_FROM } from '$lib/components/map/DatePanel.svelte';
import { matchPreset, PRESETS } from '$lib/utils/trackRangePreset';

const now = new Date(2026, 10, 15, 14, 30, 12, 345);

describe('matchPreset', () => {
	it('each preset matches the range it sets', () => {
		for (const p of PRESETS) {
			const [a, b] = p.range(now);
			expect(matchPreset(a, b, now)).toBe(p.key);
		}
	});

	it('a preset set earlier in the hour still matches', () => {
		const [a, b] = PRESETS.find((p) => p.key === '7d')!.range(subHours(now, 0.5));
		// the start moved with its own end, so the span is what counts
		expect(matchPreset(a, b, now)).toBe('7d');
	});

	it('Today also takes an end that is now', () => {
		expect(matchPreset(new Date(2026, 10, 15), now, now)).toBe('today');
	});

	it('Today set yesterday is Yesterday now', () => {
		const [a, b] = PRESETS[0].range(subDays(now, 1));
		expect(matchPreset(a, b, now)).toBe('yesterday');
	});

	it('a custom day range matches nothing', () => {
		expect(
			matchPreset(new Date(2026, 10, 10), new Date(2026, 10, 12, 23, 59, 59, 999), now)
		).toBeNull();
	});

	it('a rolling range ended more than an hour ago matches nothing', () => {
		const end = subHours(now, 3);
		expect(matchPreset(subDays(end, 7), end, now)).toBeNull();
	});

	it('a rolling span other than a preset matches nothing', () => {
		expect(matchPreset(subDays(now, 5), now, now)).toBeNull();
	});

	it('All needs the All start', () => {
		expect(matchPreset(ALL_FROM, now, now)).toBe('all');
		expect(matchPreset(new Date(2010, 0, 2), now, now)).toBeNull();
	});

	it('a drive link range matches nothing', () => {
		const s = new Date(2026, 10, 15, 8, 12, 4);
		expect(matchPreset(s, new Date(2026, 10, 15, 8, 47, 31), now)).toBeNull();
	});
});
