import { afterEach, describe, expect, it, vi } from 'vitest';
import { cacheableRange } from './cacheRange';

describe('cacheableRange', () => {
	afterEach(() => vi.useRealTimers());

	it('rounds a rolling range: start down, end up to a full hour, the same for the whole hour', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-11-15T10:20:30.123Z'));
		const a = cacheableRange(new Date('2025-11-15T10:20:30.123Z'), new Date());
		vi.setSystemTime(new Date('2026-11-15T10:55:00Z'));
		const b = cacheableRange(new Date('2025-11-15T10:55:00Z'), new Date());
		expect(a.map((d) => d.toISOString())).toEqual([
			'2025-11-15T10:00:00.000Z',
			'2026-11-15T11:00:00.000Z'
		]);
		expect(b).toEqual(a);
	});

	it('leaves a range that ended earlier as given', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-11-15T10:20:30Z'));
		const s = new Date('2026-01-01T03:04:05Z');
		const e = new Date('2026-01-02T03:04:05Z');
		expect(cacheableRange(s, e)).toEqual([s, e]);
	});
});
