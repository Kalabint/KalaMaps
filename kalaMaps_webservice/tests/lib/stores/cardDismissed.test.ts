import { describe, it, expect } from 'vitest';
import { get, writable } from 'svelte/store';
import { createCardDismissal } from '$lib/stores/cardDismissed';

function setup() {
	const follow = writable<string | null>(null);
	const dismissal = createCardDismissal(follow);
	return { follow, dismissal };
}

describe('createCardDismissal', () => {
	it('starts open', () => {
		expect(get(setup().dismissal)).toBe(false);
	});

	it('stays closed across a re-subscribe (remount)', () => {
		const { follow, dismissal } = setup();
		follow.set('1:7');
		dismissal.close();
		const unsub = dismissal.subscribe(() => {});
		unsub();
		expect(get(dismissal)).toBe(true);
		expect(get(follow)).toBe('1:7');
	});

	it('opens when the follow changes to another device', () => {
		const { follow, dismissal } = setup();
		follow.set('1:7');
		dismissal.close();
		follow.set('1:8');
		expect(get(dismissal)).toBe(false);
	});

	it('opens for the same device again after the follow was cleared', () => {
		const { follow, dismissal } = setup();
		follow.set('1:7');
		dismissal.close();
		follow.set(null);
		follow.set('1:7');
		expect(get(dismissal)).toBe(false);
	});

	it('stays closed when the follow is set to the value it already has', () => {
		const { follow, dismissal } = setup();
		follow.set('1:7');
		dismissal.close();
		follow.set('1:7');
		expect(get(dismissal)).toBe(true);
	});
});
