import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte';
import LoginPage from '../../../src/routes/+page.svelte';

describe('Login Page Component', () => {
    it('should render login form', () => {
        render(LoginPage);
        
        expect(screen.getByLabelText('Username')).toBeInTheDocument();
        expect(screen.getByLabelText('Password')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /login/i })).toBeInTheDocument();
    });

    it('should show error message when form data is invalid', () => {
        render(LoginPage, {
            data: {
                form: {
                    error: true,
                    message: 'Invalid credentials'
                }
            }
        });

        expect(screen.getByText('Invalid credentials')).toBeInTheDocument();
    });

    it('should handle form submission', async () => {
        const { container } = render(LoginPage);
        
        const usernameInput = screen.getByLabelText('Username');
        const passwordInput = screen.getByLabelText('Password');
        const form = container.querySelector('form');

        await fireEvent.input(usernameInput, { target: { value: 'testuser' } });
        await fireEvent.input(passwordInput, { target: { value: 'testpass' } });
        
        expect(usernameInput).toHaveValue('testuser');
        expect(passwordInput).toHaveValue('testpass');

        // Note: We don't test the actual form submission here as it's handled by SvelteKit's form actions
        expect(form).toHaveAttribute('method', 'POST');
    });
}); 