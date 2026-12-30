import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';

const enhanced = vi.hoisted(() => ({ submit: null as null | (() => unknown) }));
vi.mock('$app/forms', () => ({
	enhance: (_form: HTMLFormElement, submit: () => unknown) => {
		enhanced.submit = submit;
	}
}));
vi.mock('$app/stores', async () => {
	const { readable } = await import('svelte/store');
	return { page: readable({ url: new URL('http://localhost/') }) };
});

import Login from '../../src/routes/+page.svelte';

afterEach(cleanup);

type After = (answer: { result: unknown; update: () => void }) => Promise<void>;

async function signIn(result: unknown) {
	const update = vi.fn();
	await (enhanced.submit!() as After)({ result, update });
	await tick();
	return update;
}

describe('sign-in', () => {
	it('stays on the page with the user name when the post gets no answer', async () => {
		render(Login, { data: { localLoginAvailable: true } as never, form: null });
		const name = screen.getByPlaceholderText('Username') as HTMLInputElement;
		name.value = 'someone';

		const update = await signIn({ type: 'error', error: new TypeError('Load failed') });
		expect(update).not.toHaveBeenCalled();
		expect(screen.getByText('No connection. Please try again.')).toBeInTheDocument();
		expect(name.value).toBe('someone');
		expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();

		expect(await signIn({ type: 'redirect', location: '/map' })).toHaveBeenCalledOnce();
		expect(screen.queryByText('No connection. Please try again.')).toBeNull();
	});
});
