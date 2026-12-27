import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onLongPress } from '$lib/utils/longPress';

function fakeMap() {
	const on = new Map<string, (e?: unknown) => void>();
	const map = {
		on: (type: string, f: (e?: unknown) => void) => on.set(type, f),
		off: (type: string) => on.delete(type)
	};
	const touch = (type: string, x = 0, fingers = 1) => {
		const preventDefault = vi.fn();
		on.get(type)?.({
			point: { x, y: 0 },
			lngLat: { lat: 1, lng: 2 },
			originalEvent: { touches: Array(fingers), preventDefault }
		});
		return preventDefault;
	};
	return { map: map as never, touch };
}

beforeEach(() => {
	vi.useFakeTimers({ now: 10_000 });
});
afterEach(() => {
	vi.useRealTimers();
});

describe('onLongPress', () => {
	it('answers a finger held still, and keeps its release from clicking', () => {
		const handle = vi.fn();
		const { map, touch } = fakeMap();
		onLongPress(map, handle);
		touch('touchstart');
		vi.advanceTimersByTime(700);
		// Android's own event for the same press.
		touch('contextmenu');
		expect(handle).toHaveBeenCalledTimes(1);
		expect(touch('touchend')).toHaveBeenCalled();
	});

	it('leaves a drag, a pinch and a tap to the map', () => {
		const handle = vi.fn();
		const { map, touch } = fakeMap();
		onLongPress(map, handle);
		touch('touchstart');
		touch('touchmove', 30);
		vi.advanceTimersByTime(700);
		touch('touchstart');
		touch('touchstart', 0, 2);
		vi.advanceTimersByTime(700);
		touch('touchstart');
		expect(touch('touchend')).not.toHaveBeenCalled();
		vi.advanceTimersByTime(700);
		expect(handle).not.toHaveBeenCalled();
	});
});
