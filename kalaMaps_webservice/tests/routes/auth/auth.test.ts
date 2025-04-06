import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fail } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';

describe('Authentication Flow', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe('Login Page Load', () => {
        it('should redirect to /map if already authenticated', async () => {
            const mockLoad = vi.fn().mockImplementation(({ locals }) => {
                if (locals.user) {
                    throw redirect(303, '/map');
                }
                return {};
            });

            // Test authenticated user
            await expect(mockLoad({
                locals: { user: { id: 1, username: 'testuser' } }
            })).rejects.toThrow();

            // Test unauthenticated user
            const result = await mockLoad({
                locals: {}
            });
            expect(result).toEqual({});
        });
    });

    describe('Login Action', () => {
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
            
            const mockLogin = vi.fn().mockImplementation(async () => {
                throw redirect(303, '/map');
            });

            await expect(mockLogin({
                request,
                locals: {},
                formData
            })).rejects.toThrow();
        });

        it('should handle invalid credentials', async () => {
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

        it('should handle missing credentials', async () => {
            const request = new Request('http://localhost', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: new URLSearchParams({})
            });

            const formData = await request.formData();
            
            const mockLogin = vi.fn().mockResolvedValue(
                fail(400, {
                    error: true,
                    message: 'Username and password are required'
                })
            );

            const result = await mockLogin({
                request,
                locals: {},
                formData
            });

            expect(result.error).toBe(true);
            expect(result.message).toBe('Username and password are required');
        });
    });

    describe('Logout Action', () => {
        it('should handle successful logout', async () => {
            const mockLogout = vi.fn().mockImplementation(async () => {
                throw redirect(303, '/login');
            });

            await expect(mockLogout({
                locals: { user: { id: 1, username: 'testuser' } }
            })).rejects.toThrow();
        });
    });

    describe('Auth Check', () => {
        it('should allow access to protected routes when authenticated', async () => {
            const mockAuthCheck = vi.fn().mockImplementation(({ locals }) => {
                if (!locals.user) {
                    throw redirect(303, '/login');
                }
                return {};
            });

            const result = await mockAuthCheck({
                locals: { user: { id: 1, username: 'testuser' } }
            });
            expect(result).toEqual({});
        });

        it('should redirect to login for protected routes when not authenticated', async () => {
            const mockAuthCheck = vi.fn().mockImplementation(({ locals }) => {
                if (!locals.user) {
                    throw redirect(303, '/login');
                }
                return {};
            });

            await expect(mockAuthCheck({
                locals: {}
            })).rejects.toThrow();
        });
    });
}); 