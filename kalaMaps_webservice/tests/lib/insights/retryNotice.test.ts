import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import RetryNotice from '$lib/components/insights/RetryNotice.svelte';

describe('RetryNotice', () => {
	it('says what failed as an alert, and the button calls back', async () => {
		const onretry = vi.fn();
		const { getByRole } = render(RetryNotice, { message: 'Did not load (HTTP 502).', onretry });
		expect(getByRole('alert').textContent).toBe('Did not load (HTTP 502).');
		await fireEvent.click(getByRole('button', { name: /Try again/ }));
		expect(onretry).toHaveBeenCalledOnce();
	});

	it('is the button alone without a message', () => {
		const { queryByRole } = render(RetryNotice, { onretry: () => {} });
		expect(queryByRole('alert')).toBeNull();
		expect(queryByRole('button')).not.toBeNull();
	});
});
