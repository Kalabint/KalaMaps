import { describe, it, expect } from 'vitest';
import { HOLD_MS, IDLE_LOAD, SHOW_AFTER_MS, stepLoad } from '$lib/utils/loadGate';

describe('stepLoad', () => {
	it('draws nothing while nothing loads', () => {
		expect(stepLoad(IDLE_LOAD, false, 0)).toEqual({
			gate: IDLE_LOAD,
			visible: false,
			retryAt: null
		});
	});

	it('holds a load that has just started back until it is worth showing', () => {
		const started = stepLoad(IDLE_LOAD, true, 1000);
		expect(started.visible).toBe(false);
		expect(started.retryAt).toBe(1000 + SHOW_AFTER_MS);
		// Asking again early answers the same, and the wait keeps running from the
		// start of the load, not from the asking.
		expect(stepLoad(started.gate, true, 1100)).toEqual(started);
	});

	it('draws once the load has lasted its wait, and needs no second look', () => {
		const started = stepLoad(IDLE_LOAD, true, 1000);
		const up = stepLoad(started.gate, true, 1000 + SHOW_AFTER_MS);
		expect(up.visible).toBe(true);
		expect(up.retryAt).toBeNull();
		// Still loading: it stays up however the load carries on.
		expect(stepLoad(up.gate, true, 9000)).toEqual({ gate: up.gate, visible: true, retryAt: null });
	});

	it('keeps a short load invisible, and forgets it started', () => {
		const started = stepLoad(IDLE_LOAD, true, 1000);
		const ended = stepLoad(started.gate, false, 1000 + 50);
		expect(ended).toEqual({ gate: IDLE_LOAD, visible: false, retryAt: null });
		// A load starting again waits its full wait from its own start.
		expect(stepLoad(ended.gate, true, 1200).retryAt).toBe(1200 + SHOW_AFTER_MS);
	});

	it('holds the indicator up after the load ends, then takes it down', () => {
		const up = stepLoad(stepLoad(IDLE_LOAD, true, 1000).gate, true, 1000 + SHOW_AFTER_MS);
		const ended = stepLoad(up.gate, false, 1000 + SHOW_AFTER_MS + 10);
		expect(ended.visible).toBe(true);
		expect(ended.retryAt).toBe(1000 + SHOW_AFTER_MS + HOLD_MS);
		expect(stepLoad(ended.gate, false, ended.retryAt! - 1).visible).toBe(true);
		expect(stepLoad(ended.gate, false, ended.retryAt!)).toEqual({
			gate: IDLE_LOAD,
			visible: false,
			retryAt: null
		});
	});

	it('takes a load down at once once it has been up longer than the hold', () => {
		const up = stepLoad(stepLoad(IDLE_LOAD, true, 0).gate, true, SHOW_AFTER_MS);
		expect(stepLoad(up.gate, false, 9000)).toEqual({
			gate: IDLE_LOAD,
			visible: false,
			retryAt: null
		});
	});

	it('does not blink when a load that is drawn stops and starts again', () => {
		const up = stepLoad(stepLoad(IDLE_LOAD, true, 0).gate, true, SHOW_AFTER_MS);
		const gap = stepLoad(up.gate, false, SHOW_AFTER_MS + 10);
		expect(gap.visible).toBe(true);
		// Back on inside the hold: still drawn, and nothing left to wait for.
		const again = stepLoad(gap.gate, true, SHOW_AFTER_MS + 20);
		expect(again).toEqual({ gate: up.gate, visible: true, retryAt: null });
	});

	it('waits the hold from when it went up, not from when the load ended', () => {
		const up = stepLoad(stepLoad(IDLE_LOAD, true, 0).gate, true, SHOW_AFTER_MS);
		// A load that ran long and ends just after the indicator went up.
		const ended = stepLoad(up.gate, false, SHOW_AFTER_MS + 1);
		expect(ended.visible).toBe(true);
		expect(ended.retryAt).toBe(SHOW_AFTER_MS + HOLD_MS);
	});
});