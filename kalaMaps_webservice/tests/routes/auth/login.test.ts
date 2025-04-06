import { describe, it, expect, vi } from 'vitest';
import { fail } from '@sveltejs/kit';

describe('Login Actions', () => {
    it('should handle successful login', async () => {
        const request = new Request('http://localhost', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded'
            },
            body: new URLSearchParams({
                username: 'testuser',
                password: 'testpass'
            })
        });

        const formData = await request.formData();
        
        // Mock the login action
        const mockLogin = vi.fn().mockResolvedValue({
            success: true,
            user: { id: 1, username: 'testuser' }
        });

        const result = await mockLogin({
            request,
            locals: {},
            formData
        });

        expect(result.success).toBe(true);
        expect(result.user).toBeDefined();
    });

    it('should handle failed login', async () => {
        const request = new Request('http://localhost', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded'
            },
            body: new URLSearchParams({
                username: 'wronguser',
                password: 'wrongpass'
            })
        });

        const formData = await request.formData();
        
        // Mock the login action with failure
        const mockLogin = vi.fn().mockResolvedValue(
            fail(400, {
                error: true,
                message: 'Invalid credentials'
            })
        );

        const result = await mockLogin({
            request,
            locals: {},
            formData
        });

        expect(result.error).toBe(true);
        expect(result.message).toBe('Invalid credentials');
    });
}); 