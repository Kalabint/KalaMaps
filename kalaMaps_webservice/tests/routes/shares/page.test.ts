import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/svelte';

vi.mock('$app/forms', () => ({ enhance: () => {} }));
vi.mock('$app/stores', () => ({ page: { subscribe: () => () => {} } }));

import SharesPage from '../../../src/routes/(protected)/settings/shares/+page.svelte';

const share = (over: Record<string, unknown>) => ({
	tokenHash: 'h1',
	serverId: 's',
	deviceId: 4,
	deviceName: 'Phone',
	problem: null,
	viewFrom: '2026-01-01T00:00:00.000Z',
	viewTo: null,
	expiresAt: null,
	visitCount: 0,
	lastVisitAt: null,
	createdAt: '2026-01-01T00:00:00.000Z',
	expired: false,
	revoked: false,
	protected: false,
	url: 'http://x/tripshare/t',
	...over
});

const data = {
	shares: [share({ tokenHash: 'open' }), share({ tokenHash: 'locked', protected: true })],
	devices: [{ serverId: 's', id: 4, name: 'Phone', uniqueId: null }],
	serverNames: {},
	multiServer: false
};

describe('Settings > Share links', () => {
	it('the create form has an optional free-text Secret field the create action reads', () => {
		const { container } = render(SharesPage, { data: data as never, form: null });
		// the one in the create form (next to viewFrom), not the per-row editor
		const input = container.querySelector('form input[name="viewFrom"]')!
			.closest('form')!
			.querySelector('input[name="secret"]');
		expect(input).not.toBeNull();
		expect(input!.getAttribute('type')).toBe('text');
		expect(input!.getAttribute('autocomplete')).toBe('off');
		expect(input!.hasAttribute('required')).toBe(false);
	});

	it('marks protected links with a secret tag, and only those', () => {
		render(SharesPage, { data: data as never, form: null });
		expect(screen.getAllByText('password')).toHaveLength(1);
	});

	it('offers Edit on a link that runs, and on no other', () => {
		const shares = [share({ tokenHash: 'a' }), share({ tokenHash: 'b', revoked: true })];
		render(SharesPage, { data: { ...data, shares } as never, form: null });
		expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1);
	});
});
