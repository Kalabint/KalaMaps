import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';

const page = vi.hoisted(() => ({
	status: 500,
	error: null as App.Error | null,
	url: new URL('http://localhost/map-3d?ground=drape')
}));
vi.mock('$app/state', () => ({ page }));

const reconnect = vi.hoisted(() => ({ retry: vi.fn(), stop: vi.fn() }));
const startReconnect = vi.hoisted(() => vi.fn(() => reconnect));
vi.mock('$lib/utils/reconnect', () => ({ startReconnect }));

import ErrorPage from '../../src/routes/+error.svelte';

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe('error page', () => {
	it('shows a lost connection and retries the address that failed', async () => {
		page.error = { message: 'Internal Error', connectionLost: true };
		const { unmount } = render(ErrorPage);
		expect(screen.getByRole('heading')).toHaveTextContent('No connection');
		expect(screen.queryByText('500')).toBeNull();
		expect(screen.queryByRole('link')).toBeNull();
		await vi.waitFor(() =>
			expect(startReconnect).toHaveBeenCalledExactlyOnceWith(
				'http://localhost/map-3d?ground=drape'
			)
		);
		await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(reconnect.retry).toHaveBeenCalledTimes(1);
		unmount();
		expect(reconnect.stop).toHaveBeenCalledTimes(1);
	});

	it('shows the status of a server error and retries nothing', () => {
		page.error = { message: 'Internal Error' };
		render(ErrorPage);
		expect(screen.getByRole('heading')).toHaveTextContent('500');
		expect(screen.getByRole('link')).toHaveAttribute('href', '/map');
		expect(screen.queryByRole('button')).toBeNull();
		expect(startReconnect).not.toHaveBeenCalled();
	});
});
