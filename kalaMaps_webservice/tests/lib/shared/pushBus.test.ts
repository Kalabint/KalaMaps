import { describe, it, expect, vi } from 'vitest';
import {
	publishListChange,
	publishPush,
	subscribeListChange,
	subscribePush,
	PUSH_BUS_KEY,
	type PushEvent
} from '../../../src/lib/shared/pushBus';

const ev: PushEvent = { serverId: 'osmand', deviceId: 1, positions: [] };

describe('push bus', () => {
	it('delivers to every subscriber until it unsubscribes', () => {
		const a = vi.fn();
		const b = vi.fn();
		const offA = subscribePush(a);
		const offB = subscribePush(b);
		publishPush(ev);
		offA();
		publishPush(ev);
		offB();
		expect(a).toHaveBeenCalledTimes(1);
		expect(b).toHaveBeenCalledTimes(2);
		expect(a).toHaveBeenCalledWith(ev);
	});

	it('the list hint reaches its own listeners only, until they unsubscribe', () => {
		const list = vi.fn();
		const push = vi.fn();
		const offList = subscribeListChange(list);
		const offPush = subscribePush(push);
		publishListChange();
		offList();
		publishListChange();
		offPush();
		expect(list).toHaveBeenCalledTimes(1);
		expect(push).not.toHaveBeenCalled();
	});

	it('publishing with no listener is a no-op', () => {
		expect(() => publishPush(ev)).not.toThrow();
	});

	it('a throwing listener neither stops the others nor reaches the publisher', () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		const ok = vi.fn();
		const off1 = subscribePush(() => {
			throw new Error('boom');
		});
		const off2 = subscribePush(ok);
		expect(() => publishPush(ev)).not.toThrow();
		off1();
		off2();
		expect(ok).toHaveBeenCalledTimes(1);
		err.mockRestore();
	});

	it('lives on globalThis under the registry symbol, so a second bundle shares it', () => {
		expect(PUSH_BUS_KEY).toBe(Symbol.for('kalamaps.pushPositionBus'));
		const off = subscribePush(() => {});
		expect((globalThis as Record<symbol, unknown>)[PUSH_BUS_KEY]).toBeDefined();
		off();
	});
});
