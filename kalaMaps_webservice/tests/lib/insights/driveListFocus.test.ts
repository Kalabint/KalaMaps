import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/svelte';
import DriveList, { type Drive } from '$lib/components/insights/DriveList.svelte';
import { isoLocal, whenLabel } from '$lib/utils/dateLabels';

const AT = Date.now() - 3 * 86_400_000;
const DRIVE: Drive = {
	day: isoLocal(new Date(AT)),
	startedAt: AT - 600_000,
	endedAt: AT + 600_000,
	durationS: 1200,
	distanceM: 9000,
	maxKmh: 80,
	cut: false
};

function mockApi(drives: Drive[]) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			const body = url.startsWith('/api/drives/timeline')
				? { today: isoLocal(new Date()), days: [[isoLocal(new Date(AT)), 1]] }
				: { drives };
			return { ok: true, status: 200, json: async () => body };
		})
	);
}

beforeEach(() =>
	vi.stubGlobal(
		'IntersectionObserver',
		class {
			observe() {}
			disconnect() {}
			unobserve() {}
		}
	)
);
afterEach(() => vi.unstubAllGlobals());

describe('DriveList focus', () => {
	it('opens the row holding the focus', async () => {
		mockApi([DRIVE]);
		const onopen = vi.fn();
		render(DriveList, { device: 'a1b2:7', focus: AT, onselect: vi.fn(), onopen });
		await waitFor(() => expect(onopen).toHaveBeenCalledWith(DRIVE));
	});

	it('says no drive holds a focus outside every row, and leaves the window to the host', async () => {
		mockApi([DRIVE]);
		const onopen = vi.fn();
		const focus = DRIVE.endedAt + 3_600_000;
		const { findByText } = render(DriveList, { device: 'a1b2:7', focus, onselect: vi.fn(), onopen });
		await findByText(`No drive holds ${whenLabel(focus, isoLocal(new Date()))}.`);
		expect(onopen).not.toHaveBeenCalled();
	});

	it('drops the unmatched window when the range changes', async () => {
		mockApi([DRIVE]);
		const onopen = vi.fn();
		const range = { from: AT - 5 * 86_400_000, to: AT + 86_400_000 };
		const { findByText, rerender, queryByText } = render(DriveList, {
			device: 'a1b2:7',
			range,
			focus: DRIVE.endedAt + 3_600_000,
			onselect: vi.fn(),
			onopen
		});
		await findByText(/No drive holds/);
		expect(onopen).not.toHaveBeenCalled();
		await rerender({ range: { from: range.from - 86_400_000, to: range.to } });
		await waitFor(() => expect(onopen).toHaveBeenCalledWith(null));
		expect(queryByText(/No drive holds/)).toBeNull();
	});
});
