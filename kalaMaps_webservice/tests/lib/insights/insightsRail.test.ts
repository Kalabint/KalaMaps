import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { createRawSnippet, tick } from 'svelte';
import InsightsFrame from '$lib/components/insights/InsightsFrame.svelte';

vi.mock('$app/stores', async () => {
	const { readable } = await import('svelte/store');
	return { page: readable({ url: new URL('http://x/insights/route-analysis'), data: {} }) };
});

const snippet = (html: string) => createRawSnippet(() => ({ render: () => html }));
const props = {
	current: '/insights/route-analysis',
	panel: snippet('<p>list</p>'),
	dock: snippet('<p data-testid="card">drive</p>')
};

const rail = () => document.querySelector<HTMLElement>('.ins-rail')!;
const card = () => screen.getByTestId('card').closest<HTMLElement>('.ins-card')!;
const narrow = () => rail().style.width === '56px';
const widen = () => fireEvent.click(rail().querySelector<HTMLElement>('.sb-head button')!);

beforeEach(() => {
	localStorage.clear();
	// jsdom lays nothing out: the card's height needs the observer to exist.
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('insights rail with a drive open', () => {
	it('starts narrow, the same card beside it, and widens back onto it', async () => {
		render(InsightsFrame, { ...props, drive: true });
		await tick();
		expect(narrow()).toBe(true);
		const before = card();
		expect(before.classList.contains('aside')).toBe(true);
		expect(before.classList.contains('away')).toBe(false);

		await widen();
		expect(narrow()).toBe(false);
		expect(card()).toBe(before);
		expect(before.classList.contains('aside')).toBe(false);
	});

	it('keeps a choice of its own, apart from the one without a drive', async () => {
		localStorage.setItem('km_insights_rail_mini', '1');
		const { rerender } = render(InsightsFrame, { ...props, drive: true });
		await tick();
		await widen();
		await rerender({ drive: false });
		expect(narrow()).toBe(true);
		await rerender({ drive: true });
		expect(narrow()).toBe(false);
		expect(localStorage.getItem('km_insights_rail_mini')).toBe('1');

		cleanup();
		render(InsightsFrame, { ...props, drive: true });
		await tick();
		expect(narrow()).toBe(false);
	});

	it('leaves the rail without a drive to its own choice', async () => {
		const { rerender } = render(InsightsFrame, { ...props, drive: false });
		await tick();
		expect(narrow()).toBe(false);
		await rerender({ drive: true });
		expect(narrow()).toBe(true);
		await rerender({ drive: false });
		expect(narrow()).toBe(false);
	});

	it('puts the card away with a hidden panel; the handle brings both back', async () => {
		localStorage.setItem('km_insights_panel_hidden', '1');
		render(InsightsFrame, { ...props, drive: true });
		await tick();
		expect(card().classList.contains('away')).toBe(true);
		await fireEvent.click(screen.getByRole('button', { name: 'Show the panel and the drive' }));
		expect(card().classList.contains('away')).toBe(false);
	});
});
