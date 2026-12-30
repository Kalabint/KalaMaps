import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { render } from '@testing-library/svelte';
import { beforeNavigate, goto } from '$app/navigation';
import { cardOpen, selectDevice } from '$lib/stores/cardDismissed';
import { followDevice } from '$lib/stores/shared';
import Layout from '../../../src/routes/(protected)/+layout.svelte';

vi.mock('$app/navigation', () => ({ beforeNavigate: vi.fn(), goto: vi.fn() }));
vi.mock('$lib/notices/install', () => ({ installNotices: vi.fn() }));

const url = (path: string) => new URL(path, window.location.origin);

/** Runs the layout's own handler for one navigation. */
function navigate(from: string, to: string, type: 'link' | 'goto' | 'popstate' = 'link') {
	const handler = vi.mocked(beforeNavigate).mock.calls[0][0];
	window.history.replaceState({}, '', type === 'popstate' ? to : from);
	const cancel = vi.fn();
	handler({
		type,
		from: { url: url(from) },
		to: { url: url(to) },
		willUnload: false,
		cancel
	} as unknown as Parameters<typeof handler>[0]);
	return cancel;
}

describe('device card across a navigation', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		followDevice.set('1:7');
		cardOpen.show();
		render(Layout, { data: {} as never });
	});

	it.each([
		['a link with its own query', '/insights/route-analysis?device=1:7', 'link'],
		['a bare menu link', '/insights/live-delta', 'link'],
		['the back button', '/insights/route-analysis', 'popstate']
	] as const)('%s to another page closes it and keeps the follow', (_, to, type) => {
		navigate('/map?device=1:7', to, type);
		expect(get(cardOpen)).toBe(false);
		expect(get(followDevice)).toBe('1:7');
	});

	it('closes it when the handler cancels to add the query', () => {
		const cancel = navigate('/map?device=1:7', '/insights/route-analysis');
		expect(cancel).toHaveBeenCalled();
		expect(goto).toHaveBeenCalled();
		expect(get(cardOpen)).toBe(false);
	});

	it('another query on the same page leaves it open', () => {
		navigate('/map?lat=1', '/map?lat=2', 'goto');
		expect(get(cardOpen)).toBe(true);
	});

	it('a click on the followed device opens it again on the new page', () => {
		navigate('/map', '/insights/route-analysis?device=1:7');
		selectDevice('1:7', '/insights/route-analysis');
		expect(get(cardOpen)).toBe(true);
		expect(get(followDevice)).toBe('1:7');
	});
});
