import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';

vi.mock('$app/navigation', () => ({
	invalidateAll: vi.fn(),
	goto: vi.fn(),
	afterNavigate: vi.fn()
}));

import UserPage from '../../../src/routes/(protected)/settings/users/[id]/+page.svelte';

const device = (serverId: string, id: number, name: string) => ({
	serverId,
	id,
	name,
	disabled: false
});

/** The page of one user. */
async function picker(deviceKeys: string[], over: Record<string, unknown> = {}) {
	const { container } = render(UserPage, {
		data: {
			account: { id: 2, username: 'a', name: 'A', email: '', isAdmin: false, deviceKeys, ...over },
			source: '',
			own: false,
			devices: [
				device('north', 1, 'Rover'),
				device('south', 1, 'Cart'),
				device('north', 2, 'Sled'),
				device('south', 3, 'Sled'),
				device('north', 4, 'Kite')
			],
			serverNames: { north: 'North', south: 'South' }
		} as never
	});
	return container;
}

/** Whether the save would replace the user's devices. */
const sends = (c: HTMLElement) => !!c.querySelector('input[type=hidden][name=devices]');
const add = async (c: HTMLElement, name: string) => {
	await fireEvent.click(c.querySelector('.field') as HTMLElement);
	await waitFor(() => expect(c.querySelector('.panel')).toBeTruthy());
	const option = [...c.querySelectorAll('.opt')].find((o) => o.textContent?.includes(name));
	await fireEvent.click(option as HTMLElement);
};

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
		await add(c, 'Rover');
		expect(posted(c)).toEqual(['south:1', 'north:1']);
	});

	it('sends the devices only once they differ from the stored ones', async () => {
		const c = await picker(['south:1']);
		expect(sends(c)).toBe(false);
		await add(c, 'Rover');
		expect(sends(c)).toBe(true);
		await fireEvent.click(c.querySelector('[aria-label="Remove Rover"]') as HTMLElement);
		expect(sends(c)).toBe(false);
	});

	it('tells "none chosen" from unchanged', async () => {
		const c = await picker(['south:1']);
		await fireEvent.click(c.querySelector('[aria-label="Remove Cart"]') as HTMLElement);
		expect(sends(c)).toBe(true);
		expect(posted(c)).toEqual([]);
	});

	it('has no picker and sends no devices for an administrator', async () => {
		const c = await picker(['south:1'], { isAdmin: true });
		expect(c.querySelector('.dms')).toBeNull();
		expect(c).toHaveTextContent('An administrator sees all devices.');
		expect(sends(c)).toBe(false);
	});

	it('shows a grant of a device that is not listed by its number', async () => {
		const c = await picker(['gone:7']);
		expect(chips(c)).toEqual(['#7 #7']);
		expect(posted(c)).toEqual(['gone:7']);
	});
});
