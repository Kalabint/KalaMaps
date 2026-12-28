import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/svelte';

import PlaceTimes from '$lib/components/stats/PlaceTimes.svelte';
import type { Stay } from '$lib/shared/stays';

vi.stubGlobal(
	'fetch',
	vi.fn(async () => ({ ok: true, json: async () => ({ places: [] }) }))
);
afterEach(cleanup);

const at = (iso: string) => Date.parse(iso);
const unknown = (arrived: string | null, left: string | null): Stay => ({
	at: [8, 47],
	arrived: arrived ? at(arrived) : null,
	left: left ? at(left) : null,
	drive: arrived ? at(arrived) - 600_000 : null,
	lengthS: null,
	insideS: null
});

describe('PlaceTimes', () => {
	it('lists what has no record under other stops, without a time or a zero', async () => {
		render(PlaceTimes, {
			stays: [unknown(null, '2026-12-02T07:00:00Z'), unknown('2026-12-03T17:00:00Z', null)],
			period: { from: '2026-12-01', to: '2026-12-31', tz: 'UTC' },
			title: 'December 2026',
			driveHref: () => '/drive'
		});
		const row = screen.getByRole('button', { name: /Other stops/ });
		expect(row.textContent).toContain('time not recorded');
		expect(row.textContent).not.toMatch(/\d/);
		expect(screen.queryByText('Name this place')).toBeNull();
		await fireEvent.click(row);
		expect(screen.getByText('left: not recorded')).toBeTruthy();
		expect(screen.getByText('arrived: not recorded')).toBeTruthy();
		// Only the arrival has a drive to link to.
		expect(screen.getAllByRole('link')).toHaveLength(1);
	});
});
