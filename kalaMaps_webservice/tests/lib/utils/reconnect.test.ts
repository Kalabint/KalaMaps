import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetRetries, startReconnect } from '../../../src/lib/utils/reconnect';

const target = 'http://localhost/map-3d?ground=drape';
let answer: () => Promise<{ ok: boolean }>;
const offline = () => Promise.reject(new TypeError('Failed to fetch'));
const online = () => Promise.resolve({ ok: true });
const probe = vi.fn(() => answer());
const load = vi.fn();
let running: ReturnType<typeof startReconnect>[] = [];

const start = () => {
	const one = startReconnect(target, load);
	running.push(one);
	return one;
};
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const visibility = (state: string) => {
	Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
	document.dispatchEvent(new Event('visibilitychange'));
};

// waits one pause and checks that the try comes at its end, not before
async function expectPause(ms: number) {
	const before = probe.mock.calls.length;
	await wait(ms - 1);
	expect(probe).toHaveBeenCalledTimes(before);
	await wait(1);
	expect(probe).toHaveBeenCalledTimes(before + 1);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal('fetch', probe);
	answer = offline;
});

afterEach(() => {
	running.forEach((one) => one.stop());
	running = [];
	forgetRetries();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	probe.mockClear();
	load.mockClear();
});

describe('reconnect', () => {
	it('tries after 2, 4, 8 and then every 15 seconds', async () => {
		start();
		for (const ms of [2000, 4000, 8000, 15000, 15000]) await expectPause(ms);
		expect(probe).toHaveBeenCalledWith(
			'/_app/version.json',
			expect.objectContaining({ cache: 'no-store' })
		);
		expect(load).not.toHaveBeenCalled();
	});

	it('loads the target once the app answers, and stops', async () => {
		start();
		await wait(2000);
		answer = online;
		await wait(4000);
		expect(load).toHaveBeenCalledExactlyOnceWith(target);
		window.dispatchEvent(new Event('online'));
		visibility('visible');
		await wait(60000);
		expect(probe).toHaveBeenCalledTimes(2);
		expect(load).toHaveBeenCalledTimes(1);
	});

	it('does not load on an error answer', async () => {
		answer = () => Promise.resolve({ ok: false });
		start();
		await wait(2000);
		expect(load).not.toHaveBeenCalled();
	});

	it('tries at once on "online", on becoming visible and on the button', async () => {
		const one = start();
		window.dispatchEvent(new Event('online'));
		await wait(0);
		visibility('hidden');
		await wait(0);
		expect(probe).toHaveBeenCalledTimes(1);
		visibility('visible');
		await wait(0);
		one.retry();
		await wait(0);
		expect(probe).toHaveBeenCalledTimes(3);
		// none of them lengthened the pause
		await expectPause(2000);
	});

	it('has one request at a time, and gives up one that hangs', async () => {
		probe.mockImplementationOnce(
			(...args: unknown[]) =>
				new Promise((_, reject) => {
					(args[1] as RequestInit).signal?.addEventListener('abort', () => reject(new Error()));
				})
		);
		const one = start();
		await wait(2000);
		one.retry();
		window.dispatchEvent(new Event('online'));
		await wait(9999);
		expect(probe).toHaveBeenCalledTimes(1);
		await wait(1);
		await expectPause(4000);
	});

	it('goes on with longer pauses when the loaded page fails again', async () => {
		answer = online;
		start();
		await wait(2000);
		start(); // the card of the next document
		await expectPause(4000);
		start();
		await expectPause(8000);
		start();
		await expectPause(15000);
		forgetRetries(); // a page has loaded
		start();
		await expectPause(2000);
	});

	it('does nothing after stop', async () => {
		start().stop();
		window.dispatchEvent(new Event('online'));
		await wait(60000);
		expect(probe).not.toHaveBeenCalled();
	});
});
