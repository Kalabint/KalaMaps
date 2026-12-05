import { describe, it, expect } from 'vitest';
import { prunerKeptLagS, stageLags, workerOf } from '$lib/utils/stageLag';

const w = (name: string, detail: Record<string, unknown>) => ({ name, detail });
const WORKERS = [
	w('loader', { tick_s: 60 }),
	w('pruner', { tick_s: 60, holdback_s: 300, keepalive_s: 3840 }),
	w('fuposta-ingestor', { tick_s: 30 })
];

describe('stage lag limits', () => {
	it('come from what the services report, two runs of slack each', () => {
		expect(stageLags(WORKERS, 600)).toEqual({ loaderS: 720, prunerS: 420, h3S: 60 });
		expect(prunerKeptLagS(workerOf(WORKERS, 'pruner'))).toBe(4260);
	});

	it('are unknown where a service does not report its setting', () => {
		expect(stageLags([w('pruner', { tick_s: 60 })], 600)).toEqual({
			loaderS: null,
			prunerS: null,
			h3S: null
		});
	});
});
