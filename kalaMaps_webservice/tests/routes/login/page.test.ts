import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { readable } from 'svelte/store';

// The page component reads $page.url for the redirect hidden field; jsdom has
// no SvelteKit runtime, so provide a minimal page store.
vi.mock('$app/stores', () => ({
	page: readable({ url: new URL('http://localhost/') })
}));
vi.mock('$app/forms', () => ({
	enhance: () => {}
}));

import LoginPage from '../../../src/routes/+page.svelte';

const baseData = {
	needsSetup: false,
	localLoginAvailable: true,
	registrationEnabled: false,
	oidcEnabled: false,
	oidcAuthUrl: '',
	oidcClientId: '',
	oidcRedirectUri: '',
	version: 'test'
};

const oidcData = {
	oidcEnabled: true,
	oidcAuthUrl: 'https://idp/auth',
	oidcClientId: 'kalamaps'
};

describe('Login Page Component', () => {
	it('renders the local login form', () => {
		render(LoginPage, { data: baseData, form: null });

		expect(screen.getByPlaceholderText('Username')).toBeInTheDocument();
		expect(screen.getByPlaceholderText('Password')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
	});

	it('hides the OIDC button when OIDC is disabled', () => {
		render(LoginPage, { data: baseData, form: null });
		expect(screen.queryByText(/sign in with traccar/i)).not.toBeInTheDocument();
	});

	it('shows the OIDC button when OIDC is configured', () => {
		render(LoginPage, { data: { ...baseData, ...oidcData }, form: null });
		expect(screen.getByText(/sign in with traccar/i)).toBeInTheDocument();
	});

	it('shows the login error returned by the form action', () => {
		render(LoginPage, {
			data: baseData,
			form: { loginError: 'Invalid username or password' }
		});
		expect(screen.getByText('Invalid username or password')).toBeInTheDocument();
	});

	it('offers first-run admin setup instead of login when no users exist', () => {
		render(LoginPage, { data: { ...baseData, needsSetup: true }, form: null });
		expect(screen.getByRole('button', { name: /create admin account/i })).toBeInTheDocument();
		expect(screen.getByPlaceholderText('Confirm password')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /^sign in$/i })).not.toBeInTheDocument();
	});

	it('offers a register link only when registration is enabled', () => {
		render(LoginPage, { data: baseData, form: null });
		expect(screen.queryByText(/create an account/i)).not.toBeInTheDocument();

		render(LoginPage, { data: { ...baseData, registrationEnabled: true }, form: null });
		expect(screen.getByText(/create an account/i)).toBeInTheDocument();
	});

	// An OIDC-provisioned estate has no password hashes at all: the form would
	// reject every attempt as "invalid username or password", which reads as a
	// typo rather than as a login method that does not exist.
	it('hides the local form when no account can complete a password login', () => {
		render(LoginPage, {
			data: { ...baseData, ...oidcData, localLoginAvailable: false },
			form: null
		});
		expect(screen.queryByPlaceholderText('Password')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /^sign in$/i })).not.toBeInTheDocument();
		expect(screen.getByText(/sign in with traccar/i)).toBeInTheDocument();
		// Nothing precedes the OIDC button, so there is nothing to say "or" between
		expect(screen.queryByText('or')).not.toBeInTheDocument();
	});

	it('offers registration when nobody can sign in but self-registration is on', () => {
		render(LoginPage, {
			data: { ...baseData, localLoginAvailable: false, registrationEnabled: true },
			form: null
		});
		expect(screen.queryByRole('button', { name: /^sign in$/i })).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: /create an account/i })).toBeInTheDocument();
	});

	it('says so plainly when no login method exists at all', () => {
		render(LoginPage, { data: { ...baseData, localLoginAvailable: false }, form: null });
		expect(screen.getByText(/no login method is available/i)).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /^sign in$/i })).not.toBeInTheDocument();
		expect(screen.queryByText(/sign in with traccar/i)).not.toBeInTheDocument();
	});
});
