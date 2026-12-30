import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/svelte';
import { afterNavigate } from '$app/navigation';
import BottomMenu from '$lib/components/BottomMenu.svelte';

vi.mock('$app/stores', async () => {
	const { readable } = await import('svelte/store');
	const user = { username: 'ada', name: 'Ada', isAdmin: false, prefs: { theme: 'dark' } };
	return { page: readable({ url: new URL('http://x/map'), data: { user } }) };
});

const account = () => screen.getByRole('button', { name: 'Account' });
const menu = () => document.querySelector('.account-menu');
/** The popup fades out: closed shows on the button at once. */
const isOpen = () => account().getAttribute('aria-expanded') === 'true';

async function openMenu() {
	render(BottomMenu);
	await fireEvent.click(account());
}

beforeEach(() => {
	vi.stubGlobal('matchMedia', () => ({
		matches: false,
		addEventListener: vi.fn(),
		removeEventListener: vi.fn()
	}));
	Element.prototype.animate = vi.fn(
		() => ({ cancel: vi.fn(), finished: Promise.resolve() }) as unknown as Animation
	);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

describe('account popup', () => {
	it('holds the own pages as links, the colour switch and Log out, no Settings', async () => {
		await openMenu();
		const links = [...menu()!.querySelectorAll('a')].map((a) => a.getAttribute('href'));
		expect(links).toEqual([
			'/settings/preferences',
			'/settings/access-keys',
			'/settings/shares/mine'
		]);
		const buttons = [...menu()!.querySelectorAll('button')].map((b) =>
			b.textContent!.replace('logout', '').trim()
		);
		expect(buttons).toEqual(['Dark', 'Auto', 'Bright', 'Log out']);
	});

	it('closes on Escape and on a second tap, with the focus on Account', async () => {
		await openMenu();
		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(isOpen()).toBe(false);
		expect(document.activeElement).toBe(account());

		await fireEvent.click(account());
		(document.activeElement as HTMLElement).blur();
		await fireEvent.click(account());
		expect(isOpen()).toBe(false);
		expect(document.activeElement).toBe(account());
	});

	it('closes on a press outside, not on one inside', async () => {
		await openMenu();
		await fireEvent.pointerDown(menu()!.querySelector('.account-who')!);
		expect(isOpen()).toBe(true);
		await fireEvent.pointerDown(screen.getByRole('button', { name: 'Map' }));
		expect(isOpen()).toBe(false);
	});

	it('closes on a link and gives Account the focus back after the navigation', async () => {
		await openMenu();
		const link = menu()!.querySelector('a')!;
		link.addEventListener('click', (e) => e.preventDefault());
		await fireEvent.click(link);
		expect(isOpen()).toBe(false);
		account().blur(); // SvelteKit's focus reset
		vi.mocked(afterNavigate).mock.calls[0][0]({} as never);
		expect(document.activeElement).toBe(account());
	});

	it('stores a chosen colour mode with the account', async () => {
		const fetchMock = vi.fn(async () => ({ ok: true }));
		vi.stubGlobal('fetch', fetchMock);
		await openMenu();
		await fireEvent.click(screen.getByRole('button', { name: 'Bright' }));
		expect(fetchMock).toHaveBeenCalledWith('/api/user/prefs', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: '{"theme":"bright"}'
		});
		expect(isOpen()).toBe(true);
	});
});
