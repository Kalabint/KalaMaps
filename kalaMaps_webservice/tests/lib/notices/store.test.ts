import { describe, it, expect, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { raiseNotice, clearNotice, activeNotice } from '$lib/notices/store';

function reset() {
	for (const id of ['a', 'b', 'session-expired', 'ws-connection']) clearNotice(id);
}

describe('notices store', () => {
	beforeEach(reset);

	it('is empty by default', () => {
		expect(get(activeNotice)).toBeNull();
	});

	it('shows a raised notice', () => {
		raiseNotice({ id: 'a', severity: 'local', message: 'hi' });
		expect(get(activeNotice)?.id).toBe('a');
	});

	it('worst severity wins: blocking > degraded > local', () => {
		raiseNotice({ id: 'a', severity: 'local', message: 'local' });
		raiseNotice({ id: 'b', severity: 'degraded', message: 'degraded' });
		expect(get(activeNotice)?.id).toBe('b');
		raiseNotice({ id: 'session-expired', severity: 'blocking', message: 'blocking' });
		expect(get(activeNotice)?.id).toBe('session-expired');
	});

	it('clearing the worst falls back to the next-worst', () => {
		raiseNotice({ id: 'a', severity: 'degraded', message: 'degraded' });
		raiseNotice({ id: 'b', severity: 'blocking', message: 'blocking' });
		clearNotice('b');
		expect(get(activeNotice)?.id).toBe('a');
	});

	it('raising the same id replaces the notice', () => {
		raiseNotice({ id: 'a', severity: 'local', message: 'first' });
		raiseNotice({ id: 'a', severity: 'local', message: 'second' });
		expect(get(activeNotice)?.message).toBe('second');
	});

	it('clearing an unknown id is a no-op', () => {
		raiseNotice({ id: 'a', severity: 'local', message: 'hi' });
		clearNotice('nope');
		expect(get(activeNotice)?.id).toBe('a');
	});

	it('gives the pill to blocking, degraded, local, a hint and loading in that order', () => {
		const order = ['blocking', 'degraded', 'local', 'hint', 'loading'] as const;
		for (const severity of [...order].reverse()) {
			raiseNotice({ id: severity, severity, message: severity });
		}
		for (const severity of order) {
			expect(get(activeNotice)?.id).toBe(severity);
			clearNotice(severity);
		}
	});
});
