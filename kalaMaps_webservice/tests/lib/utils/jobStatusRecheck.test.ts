import { describe, expect, it } from 'vitest';
import { jobOutcome } from '$lib/utils/jobStatus';

describe('jobOutcome of a check of the stored positions', () => {
	const job = { id: 1, kind: 'loader.recheck', status: 'done' };

	it('names what it checked and what changed', () => {
		const result = { checked: 1200, dropped: 3, restored: 0 };
		expect(jobOutcome({ ...job, result })?.text).toBe(
			"Done: 1'200 positions checked, 3 newly dropped, 0 brought back"
		);
	});
});
