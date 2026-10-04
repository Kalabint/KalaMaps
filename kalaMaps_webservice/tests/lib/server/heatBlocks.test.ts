import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn(), kmQueryLong: vi.fn() }));
const { rangeParts } = await import('$lib/server/heatBlocks');

const t = (s: string) => Date.parse(s);

describe('rangeParts', () => {
	const now = t('2026-10-04T15:00:00Z');

	it('splits a range up to now into closed months, this month and today', () => {
		expect(rangeParts(t('2017-01-01T00:00:00Z'), t('2026-10-04T16:00:00Z'), now)).toEqual([
			{ from: t('2017-01-01T00:00:00Z'), to: t('2026-10-01T00:00:00Z') - 1, cached: true },
			{ from: t('2026-10-01T00:00:00Z'), to: t('2026-10-04T00:00:00Z') - 1, cached: true },
			{ from: t('2026-10-04T00:00:00Z'), to: t('2026-10-04T16:00:00Z'), cached: false }
		]);
	});

	it('keeps a past range whole where it ends', () => {
		expect(rangeParts(t('2025-01-01T00:00:00Z'), t('2025-06-30T00:00:00Z'), now)).toEqual([
			{ from: t('2025-01-01T00:00:00Z'), to: t('2025-06-30T00:00:00Z'), cached: true }
		]);
	});

	it('reads yesterday live until the pruner has written it', () => {
		const parts = rangeParts(t('2026-10-02T00:00:00Z'), t('2026-10-04T01:00:00Z'), t('2026-10-04T00:10:00Z'));
		expect(parts.at(-1)).toEqual({ from: t('2026-10-03T00:00:00Z'), to: t('2026-10-04T01:00:00Z'), cached: false });
	});
});
