import { describe, it, expect, vi, afterEach } from 'vitest';
import { installRing, ringEntries } from '$lib/comments/errorRing';

function fakeWindow(status = 200) {
	const target = new EventTarget();
	const win = {
		console: { error: vi.fn(), warn: vi.fn() },
		fetch: vi.fn(async () => new Response(null, { status })),
		addEventListener: target.addEventListener.bind(target),
		removeEventListener: target.removeEventListener.bind(target)
	};
	return win as unknown as Window & typeof globalThis;
}

let uninstall: (() => void) | undefined;
afterEach(() => uninstall?.());

describe('the ring of errors', () => {
	it('keeps the last 20, and the console still gets every one', () => {
		const win = fakeWindow();
		const spy = win.console.error;
		uninstall = installRing(win);
		for (let i = 0; i < 25; i++) win.console.error('fault', i);
		expect(ringEntries()).toHaveLength(20);
		expect(ringEntries()[0].text).toBe('fault 5');
		expect(spy).toHaveBeenCalledTimes(25);
	});

	it('notes failed requests without their secrets, not good or given up ones', async () => {
		const win = fakeWindow(404);
		uninstall = installRing(win);
		await win.fetch('/api/x?token=abc', { method: 'POST' });
		expect(ringEntries().map((e) => e.text)).toEqual(['POST /api/x?token=<hidden> 404']);

		uninstall();
		const gone = fakeWindow();
		gone.fetch = vi.fn().mockRejectedValue(new DOMException('gone', 'AbortError'));
		uninstall = installRing(gone);
		await expect(gone.fetch('/api/y')).rejects.toThrow('gone');
		expect(ringEntries()).toEqual([]);
	});

	it('puts everything back and forgets on uninstall', () => {
		const win = fakeWindow();
		const { fetch } = win;
		const { warn } = win.console;
		uninstall = installRing(win);
		win.console.warn('once');
		uninstall();
		expect(win.fetch).toBe(fetch);
		expect(win.console.warn).toBe(warn);
		expect(ringEntries()).toEqual([]);
	});
});
