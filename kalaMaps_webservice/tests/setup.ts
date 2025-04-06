import '@testing-library/jest-dom';
import { vi } from 'vitest';
import { readable } from 'svelte/store';

// Mock SvelteKit's app navigation
vi.mock('$app/navigation', () => ({
    goto: vi.fn(),
    beforeNavigate: vi.fn(),
    afterNavigate: vi.fn()
}));

// Mock SvelteKit's environment variables
vi.mock('$app/environment', () => ({
    browser: true,
    dev: true,
    building: false
}));

// Mock SvelteKit's stores
vi.mock('$app/stores', () => ({
    page: readable({}),
    navigating: readable(null),
    updated: readable(false)
}));

// Add any global test setup here
beforeAll(() => {
    // Setup any global test environment
});

afterAll(() => {
    // Cleanup any global test environment
});

// Mock window.matchMedia for components that might use media queries
Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation(query => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
    })),
}); 