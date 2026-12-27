import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));

import UsersPage from '../../../src/routes/(protected)/settings/users/+page.svelte';

const device = (serverId: string, id: number, name: string) => ({
	serverId,
	id,
	name,
	disabled: false
});

/** The device picker of one user, opened. */
async function picker(deviceKeys: string[]) {
	const { container, getByText } = render(UsersPage, {
		data: {
			users: [{ id: 1, username: 'a', name: 'A', email: '', isAdmin: false, deviceKeys }],
			devices: [
				device('north', 1, 'Rover'),
				device('south', 1, 'Cart'),
				device('north', 2, 'Sled'),
				device('south', 3, 'Sled'),
				device('north', 4, 'Kite')
			],
			serverNames: { north: 'North', south: 'South' }
		} as never,
		form: null
	});
	await fireEvent.click(getByText(`Show (${deviceKeys.length})`));
	await waitFor(() => expect(container.querySelector('.field')).toBeTruthy());
	return container;
}

const chips = (c: HTMLElement) =>
	[...c.querySelectorAll('.chip')].map((e) =>
		[e.firstChild?.textContent, e.querySelector('.chip-id')?.textContent]
			.map((t) => t?.trim())
			.join(' ')
	);
const posted = (c: HTMLElement) =>
	[...c.querySelectorAll('input[type=hidden][name=deviceIds]')].map(
		(i) => (i as HTMLInputElement).value
	);

describe('device access of a user', () => {
	it('names the server only where a number or a name occurs twice', async () => {
		const c = await picker(['north:1', 'south:1', 'north:2', 'south:3', 'north:4']);
		expect(chips(c)).toEqual([
			'Rover #1 · North',
			'Cart #1 · South',
			'Sled #2 · North',
			'Sled #3 · South',
			'Kite #4'
		]);
	});

	it('posts reference keys, one device of a shared number at a time', async () => {
		const c = await picker(['south:1']);
		expect(posted(c)).toEqual(['south:1']);
		await fireEvent.click(c.querySelector('.field') as HTMLElement);
		await waitFor(() => expect(c.querySelector('.panel')).toBeTruthy());
		const rover = [...c.querySelectorAll('.opt')].find((o) => o.textContent?.includes('Rover'));
		await fireEvent.click(rover as HTMLElement);
		expect(posted(c)).toEqual(['south:1', 'north:1']);
	});

	it('shows a grant of a device that is not listed by its number', async () => {
		const c = await picker(['gone:7']);
		expect(chips(c)).toEqual(['#7 #7']);
		expect(posted(c)).toEqual(['gone:7']);
	});
});
