import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { escStopsFollow } from '$lib/utils/follow/escStopsFollow';

let following = true;
const stop = vi.fn();
let remove: () => void;

function press(target: EventTarget = document.body, init: KeyboardEventInit = {}) {
	const e = new KeyboardEvent('keydown', {
		key: 'Escape',
		bubbles: true,
		cancelable: true,
		...init
	});
	target.dispatchEvent(e);
	vi.runAllTimers();
}

beforeEach(() => {
	vi.useFakeTimers();
	following = true;
	remove = escStopsFollow(() => following, stop);
});

afterEach(() => {
	remove();
	vi.useRealTimers();
	vi.clearAllMocks();
	document.body.innerHTML = '';
});

describe('escStopsFollow', () => {
	it('stops a follow on an Escape nobody took, once per press', () => {
		press();
		press(document.body, { repeat: true });
		press(document.body, { key: 'Enter' });
		expect(stop).toHaveBeenCalledTimes(1);
	});

	it('does nothing when nothing is followed, or after removal', () => {
		following = false;
		press();
		following = true;
		remove();
		press();
		expect(stop).not.toHaveBeenCalled();
	});

	it('leaves the press to a handler that takes it, also one added later', () => {
		const popup = (e: Event) => e.preventDefault();
		window.addEventListener('keydown', popup);
		press();
		window.removeEventListener('keydown', popup);
		expect(stop).not.toHaveBeenCalled();
	});

	it('leaves the press to a text field and to an open dialog', () => {
		document.body.innerHTML = '<input type="search"><textarea></textarea>';
		for (const field of document.body.children) press(field);
		document.body.innerHTML = '<dialog open></dialog>';
		press();
		expect(stop).not.toHaveBeenCalled();
		document.body.innerHTML = '<input type="range">';
		press(document.body.firstElementChild!);
		expect(stop).toHaveBeenCalledTimes(1);
	});
});
