import { describe, expect, it, vi } from 'vitest';
import { isConnectionLost } from '../../../src/lib/utils/connectionLost';
import { handleError } from '../../../src/hooks.client';

const url = 'http://host/_app/immutable/nodes/7.abc.js';
const lost = [
	`Failed to fetch dynamically imported module: ${url}`, // Chromium
	`error loading dynamically imported module: ${url}`, // Firefox
	'Importing a module script failed.', // Safari
	'Failed to fetch',
	'Failed to fetch (host:27155)',
	'NetworkError when attempting to fetch resource.',
	'Load failed',
	'network error',
	'Error in input stream'
];

describe('isConnectionLost', () => {
	it.each(lost)('takes "%s" for a lost connection', (message) => {
		expect(isConnectionLost(new TypeError(message))).toBe(true);
	});

	it("takes Vite's missing page stylesheet for one", () => {
		expect(isConnectionLost(new Error('Unable to preload CSS for /_app/a.css'))).toBe(true);
	});

	it.each([
		new TypeError("Cannot read properties of undefined (reading 'x')"),
		new TypeError('Failed to fetch devices: 500'),
		new Error('Failed to fetch'),
		new SyntaxError('Unexpected token'),
		'Failed to fetch',
		{ message: 'Load failed' },
		null
	])('leaves %s alone', (error) => {
		expect(isConnectionLost(error)).toBe(false);
	});
});

describe('client handleError', () => {
	const call = (error: unknown) =>
		handleError({ error, status: 500, message: 'Internal Error', event: {} as never });

	it('marks a lost connection and leaves every other error to SvelteKit', () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(call(new TypeError('Load failed'))).toEqual({
			message: 'Internal Error',
			connectionLost: true
		});
		expect(call(new Error('boom'))).toBeUndefined();
		expect(log).toHaveBeenCalledTimes(2);
		log.mockRestore();
	});
});
