import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { recheckSocket, CLOSE_UNAUTHORISED, type RecheckSocket } from '$lib/shared/relayRecheck';

// The relay authorises a socket once, at the upgrade. recheckSocket is what ends
// it when the session, the user or the share link behind it stops being valid.

function fakeSocket() {
	const closed: { code: number; reason: string }[] = [];
	let onClose: () => void = () => {};
	const ws: RecheckSocket = {
		readyState: 1,
		close(code, reason) {
			closed.push({ code, reason });
			ws.readyState = 3;
			onClose();
		},
		on(_event, listener) {
			onClose = listener;
		}
	};
	return { ws, closed, clientCloses: () => ((ws.readyState = 3), onClose()) };
}

describe('recheckSocket', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('keeps the socket while the check passes', async () => {
		const { ws, closed } = fakeSocket();
		const check = vi.fn(async () => null);
		recheckSocket(ws, check, 1000);
		await vi.advanceTimersByTimeAsync(3500);
		expect(check).toHaveBeenCalledTimes(3);
		expect(closed).toEqual([]);
	});

	it('closes the socket with the verdict and stops checking', async () => {
		const { ws, closed } = fakeSocket();
		let valid = true;
		const check = vi.fn(async () =>
			valid ? null : { code: CLOSE_UNAUTHORISED, reason: 'Session no longer valid' }
		);
		recheckSocket(ws, check, 1000);
		await vi.advanceTimersByTimeAsync(1000);
		expect(closed).toEqual([]);
		valid = false;
		await vi.advanceTimersByTimeAsync(1000);
		expect(closed).toEqual([{ code: 1008, reason: 'Session no longer valid' }]);
		await vi.advanceTimersByTimeAsync(5000);
		expect(check).toHaveBeenCalledTimes(2);
	});

	it('stops checking once the client has closed the socket', async () => {
		const { ws, clientCloses } = fakeSocket();
		const check = vi.fn(async () => null);
		recheckSocket(ws, check, 1000);
		await vi.advanceTimersByTimeAsync(1000);
		clientCloses();
		await vi.advanceTimersByTimeAsync(5000);
		expect(check).toHaveBeenCalledTimes(1);
	});

	it('keeps the socket when a check throws, and checks again', async () => {
		const { ws, closed } = fakeSocket();
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		let calls = 0;
		const check = vi.fn(async () => {
			if (++calls === 1) throw new Error('database unreachable');
			return { code: CLOSE_UNAUTHORISED, reason: 'Session no longer valid' };
		});
		recheckSocket(ws, check, 1000);
		await vi.advanceTimersByTimeAsync(1000);
		expect(closed).toEqual([]);
		await vi.advanceTimersByTimeAsync(1000);
		expect(closed).toHaveLength(1);
		errors.mockRestore();
	});

	it('does not start a check while the previous one is still running', async () => {
		const { ws } = fakeSocket();
		let release: (v: null) => void = () => {};
		const check = vi.fn(() => new Promise<null>((resolve) => (release = resolve)));
		recheckSocket(ws, check, 1000);
		await vi.advanceTimersByTimeAsync(3500);
		expect(check).toHaveBeenCalledTimes(1);
		release(null);
		await vi.advanceTimersByTimeAsync(1000);
		expect(check).toHaveBeenCalledTimes(2);
	});
});
