import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/svelte';
import UsersPage from '../../../src/routes/(protected)/settings/users/+page.svelte';

const user = (over: Record<string, unknown>) => ({
	id: 1,
	username: 'kim',
	name: 'kim',
	email: '',
	isAdmin: false,
	disabled: false,
	expiresAt: null,
	deviceKeys: [] as string[],
	source: '',
	...over
});

describe('Users page: the list', () => {
	it('gives each user one line that leads to the page, with only what applies', () => {
		const { container } = render(UsersPage, {
			data: {
				users: [
					user({ isAdmin: true }),
					user({
						id: 2,
						name: 'Robin',
						username: 'traccar-5',
						disabled: true,
						expiresAt: '2001-02-03T00:00:00.000Z',
						deviceKeys: ['a:1'],
						source: 'Traccar'
					})
				]
			} as never
		});
		const lines = [...container.querySelectorAll('tr.dev-line')];
		expect(lines.map((l) => l.querySelector('a')!.getAttribute('href'))).toEqual([
			'/settings/users/1',
			'/settings/users/2'
		]);
		expect(
			lines.map((l) =>
				[...l.querySelectorAll('.dev-meta > span')].map((s) => s.textContent!.trim())
			)
		).toEqual([
			['Administrator', 'all devices'],
			['traccar-5', 'Disabled', 'Expired', '1 device', 'Traccar']
		]);
		expect(lines.map((l) => l.classList.contains('put-away'))).toEqual([false, true]);
	});
});
