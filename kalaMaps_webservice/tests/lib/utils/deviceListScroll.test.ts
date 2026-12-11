import { describe, it, expect, vi } from 'vitest';
import { followedRowKey, scrollRowIntoView } from '$lib/utils/deviceListScroll';

const devs = [
	{ serverId: 'a', id: 1 },
	{ serverId: 'b', deviceId: 1 },
	{ serverId: 'b', id: 2 }
];

describe('followedRowKey', () => {
	it('disambiguates a colliding id by the live server', () => {
		expect(followedRowKey(devs, 1, 'b')).toBe('b:1');
		expect(followedRowKey(devs, 1, 'a')).toBe('a:1');
		expect(followedRowKey(devs, 1, null)).toBe('a:1');
	});
	it('is null with no follow or no such device', () => {
		expect(followedRowKey(devs, null, 'a')).toBeNull();
		expect(followedRowKey(devs, 2, 'a')).toBeNull();
	});
});

describe('scrollRowIntoView', () => {
	function list() {
		const el = document.createElement('div');
		el.innerHTML = '<button data-key="a:1"></button><button data-key="b:1"></button>';
		const spies = [...el.children].map((c) => (c.scrollIntoView = vi.fn()));
		return { el, spies };
	}
	it('scrolls the matching row at once, nearest', () => {
		const { el, spies } = list();
		expect(scrollRowIntoView(el, 'b:1')).toBe(true);
		expect(spies[1]).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' });
		expect(spies[0]).not.toHaveBeenCalled();
	});
	it('does nothing without a list, key or row', () => {
		const { el } = list();
		expect(scrollRowIntoView(null, 'a:1')).toBe(false);
		expect(scrollRowIntoView(el, null)).toBe(false);
		expect(scrollRowIntoView(el, 'c:9')).toBe(false);
	});
});
