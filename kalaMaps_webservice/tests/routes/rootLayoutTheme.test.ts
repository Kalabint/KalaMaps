import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import { tick } from 'svelte';

const page = vi.hoisted(() => ({ set: (_: unknown) => {} }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	const store = writable<unknown>({ data: {}, error: null });
	page.set = store.set;
	return { page: store };
});

import Layout from '../../src/routes/+layout.svelte';

const user = (theme: string) => ({ data: { user: { prefs: { theme } } }, error: null });
const attr = () => document.documentElement.dataset.theme;

afterEach(() => {
	cleanup();
	delete document.documentElement.dataset.theme;
});

describe('root layout theme', () => {
	it("follows the page data's user, dark without one", async () => {
		page.set(user('bright'));
		render(Layout);
		await tick();
		expect(attr()).toBe('bright');

		page.set({ data: {}, error: null }); // logout
		await tick();
		expect(attr()).toBe('dark');

		page.set(user('auto')); // login
		await tick();
		expect(attr()).toBe('auto');
	});

	it('leaves the served mode on an error page', async () => {
		document.documentElement.dataset.theme = 'bright';
		page.set({ data: {}, error: { message: 'Not Found' } });
		render(Layout);
		await tick();
		expect(attr()).toBe('bright');
	});
});
