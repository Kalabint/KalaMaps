import { describe, it, expect } from 'vitest';
import { get, writable } from 'svelte/store';
import { createCardOpen, clickAction } from '$lib/stores/cardDismissed';

function setup() {
	const follow = writable<string | null>(null);
	const card = createCardOpen(follow);
	return { follow, card };
}

describe('createCardOpen', () => {
	it('starts closed', () => {
		expect(get(setup().card)).toBe(false);
	});

	it('a follow set by code leaves the card closed', () => {
		const { follow, card } = setup();
		follow.set('1:7');
		expect(get(card)).toBe(false);
	});

	it('a follow then show opens it', () => {
		const { follow, card } = setup();
		follow.set('1:7');
		card.show();
		expect(get(card)).toBe(true);
	});

	it('close stays closed across a re-subscribe (remount)', () => {
		const { follow, card } = setup();
		follow.set('1:7');
		card.show();
		card.close();
		const unsub = card.subscribe(() => {});
		unsub();
		expect(get(card)).toBe(false);
		expect(get(follow)).toBe('1:7');
	});

	it('a new follow without show closes it', () => {
		const { follow, card } = setup();
		follow.set('1:7');
		card.show();
		follow.set('1:8');
		expect(get(card)).toBe(false);
	});

	it('clearing the follow closes it', () => {
		const { follow, card } = setup();
		follow.set('1:7');
		card.show();
		follow.set(null);
		expect(get(card)).toBe(false);
	});

	it('setting the follow to the value it already has changes nothing', () => {
		const { follow, card } = setup();
		follow.set('1:7');
		card.show();
		follow.set('1:7');
		expect(get(card)).toBe(true);
	});
});

describe('clickAction', () => {
	it('follows a device that is not followed', () => {
		expect(clickAction(null, '1:7', false)).toBe('follow');
		expect(clickAction('1:8', '1:7', true)).toBe('follow');
	});

	it('shows the closed card of the followed device', () => {
		expect(clickAction('1:7', '1:7', false)).toBe('show');
	});

	it('clears the follow when the followed device card is open', () => {
		expect(clickAction('1:7', '1:7', true)).toBe('unfollow');
	});
});
