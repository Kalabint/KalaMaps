import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddressSearchControl } from '$lib/utils/addressSearchControl';

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.textContent = '';
});

/** The control, opened, over a fetch that finds one place for any text. */
function opened() {
	const fetched = vi.fn(() =>
		Promise.resolve(
			new Response(
				JSON.stringify({
					features: [{ bbox: [1, 2, 3, 4], properties: { display_name: 'Testplace' } }]
				})
			)
		)
	);
	vi.stubGlobal('fetch', fetched);
	const picked = vi.fn();
	const root = new AddressSearchControl(picked).onAdd({} as never);
	document.body.append(root);
	const get = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
	get<HTMLButtonElement>('.km-place-open').click();
	const input = get<HTMLInputElement>('.km-place-input');
	const type = (text: string) => {
		input.value = text;
		input.dispatchEvent(new Event('input'));
	};
	const enter = () =>
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	const results = () => root.querySelectorAll('.km-place-result');
	const note = () => {
		const p = get<HTMLParagraphElement>('.km-place-note');
		return p.hidden ? '' : p.textContent;
	};
	const go = () => get<HTMLButtonElement>('.km-place-go').click();
	return { fetched, picked, type, enter, go, results, note };
}

describe('AddressSearchControl', () => {
	it('sends nothing while typing, and the text once on Enter or the magnifier', async () => {
		const box = opened();
		expect(box.note()).toBe('Press Enter to search');
		box.type('testplace');
		expect(box.fetched).not.toHaveBeenCalled();
		box.enter();
		box.go();
		await vi.waitFor(() => expect(box.results()).toHaveLength(1));
		expect(box.fetched).toHaveBeenCalledTimes(1);
		expect(box.picked).not.toHaveBeenCalled();
	});

	it('takes the results away when the text is another one', async () => {
		const box = opened();
		box.type('testplace');
		box.go();
		await vi.waitFor(() => expect(box.results()).toHaveLength(1));
		box.type('testplaces');
		expect(box.results()).toHaveLength(0);
		expect(box.note()).toBe('');
	});

	it('sends nothing for an empty or too short text', () => {
		const box = opened();
		box.enter();
		box.type('ab');
		box.go();
		expect(box.note()).toBe('Type at least 3 characters.');
		expect(box.fetched).not.toHaveBeenCalled();
	});
});
