import { describe, it, expect, beforeEach } from 'vitest';
import { followDevice } from '$lib/stores/shared';
import { get, writable } from 'svelte/store';
import { createCardOpen, clickAction, selectDevice, cardOpen, isMapPath } from '$lib/stores/cardDismissed';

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
	it('with nothing followed, follows and shows the card', () => {
		expect(clickAction(null, '1:7', false)).toBe('follow');
	});

	it('with a card open, follows the other device and shows its card', () => {
		expect(clickAction('1:8', '1:7', true)).toBe('follow');
	});

	it('with the card closed, follows the other device and keeps the card hidden', () => {
		expect(clickAction('1:8', '1:7', false)).toBe('followOnly');
	});

	it('shows the closed card of the followed device', () => {
		expect(clickAction('1:7', '1:7', false)).toBe('show');
	});

	it('clears the follow when the followed device card is open', () => {
		expect(clickAction('1:7', '1:7', true)).toBe('unfollow');
	});
});

describe('clickAction off the map', () => {
	it('follows a device that is not followed, without the card', () => {
		expect(clickAction(null, '1:7', false, false)).toBe('followOnly');
		expect(clickAction('1:8', '1:7', true, false)).toBe('followOnly');
	});

	it('shows the card on a second click and unfollows with it open, as on the map', () => {
		expect(clickAction('1:7', '1:7', false, false)).toBe('show');
		expect(clickAction('1:7', '1:7', true, false)).toBe('unfollow');
	});
});

describe('isMapPath', () => {
	it('is /map and below it only', () => {
		expect(isMapPath('/map')).toBe(true);
		expect(isMapPath('/map/x')).toBe(true);
		expect(isMapPath('/mapping')).toBe(false);
		expect(isMapPath('/insights/route-analysis')).toBe(false);
	});
});

describe('selectDevice by page', () => {
	beforeEach(() => {
		followDevice.set(null);
		cardOpen.close();
	});

	it('on /map a first click follows and opens the card', () => {
		selectDevice('1:7', '/map');
		expect(get(followDevice)).toBe('1:7');
		expect(get(cardOpen)).toBe(true);
	});

	it('elsewhere a first click only follows; the second opens the card; the third unfollows', () => {
		selectDevice('1:7', '/insights/route-analysis');
		expect(get(followDevice)).toBe('1:7');
		expect(get(cardOpen)).toBe(false);
		selectDevice('1:7', '/insights/route-analysis');
		expect(get(cardOpen)).toBe(true);
		selectDevice('1:7', '/insights/route-analysis');
		expect(get(followDevice)).toBeNull();
	});

	it('elsewhere, switching to another device follows it with the card closed', () => {
		selectDevice('1:7', '/map');
		selectDevice('1:8', '/insights/live-delta');
		expect(get(followDevice)).toBe('1:8');
		expect(get(cardOpen)).toBe(false);
	});

	it('on /map a hidden card stays hidden over another device, and a second click shows it', () => {
		selectDevice('1:7', '/map');
		cardOpen.close();
		selectDevice('1:8', '/map');
		expect(get(followDevice)).toBe('1:8');
		expect(get(cardOpen)).toBe(false);
		selectDevice('1:8', '/map');
		expect(get(cardOpen)).toBe(true);
	});
});
