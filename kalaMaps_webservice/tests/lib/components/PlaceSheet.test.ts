import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PlaceSheet from '$lib/components/PlaceSheet.svelte';
import { placeSheet } from '$lib/stores/places';

vi.mock('$app/navigation', () => ({ pushState: vi.fn() }));
vi.mock('$lib/utils/mapInit', () => ({ createKalaMap: vi.fn(() => null) }));

beforeEach(() => {
	// jsdom has no modal dialogs.
	HTMLDialogElement.prototype.showModal = function () {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function () {
		this.open = false;
	};
});
afterEach(() => {
	cleanup();
	placeSheet.set(null);
});

async function open(at: Parameters<typeof placeSheet.set>[0]) {
	const view = render(PlaceSheet);
	placeSheet.set(at);
	await tick();
	const field = view.getByLabelText('Name') as HTMLInputElement;
	const tap = (icon: string) => fireEvent.click(view.getByRole('button', { name: icon }));
	const type = (value: string) => fireEvent.input(field, { target: { value } });
	return { field, tap, type };
}

describe('PlaceSheet icons', () => {
	it('fill their word into an empty name and into another icon’s word', async () => {
		const { field, tap } = await open({ lat: 1, lon: 2 });
		for (const [icon, word] of [
			['home', 'Home'],
			['work', 'Work'],
			['school', 'School'],
			['shopping', 'Shopping'],
			['sports', 'Sports'],
			['family', 'Family'],
			['place', '']
		]) {
			await tap(icon);
			expect(field.value).toBe(word);
		}
		// The keyboard stays down: the field was not given the focus.
		expect(document.activeElement).not.toBe(field);
	});

	it('never touch a typed name, one of the words included', async () => {
		const { field, tap, type } = await open({ lat: 1, lon: 2 });
		await type('Gran');
		await tap('family');
		expect(field.value).toBe('Gran');
		await type('');
		await tap('work');
		expect(field.value).toBe('Work');
		await type('Home');
		await tap('school');
		expect(field.value).toBe('Home');
	});

	it('leave the name of a place being edited', async () => {
		const place = { id: 1, name: 'Home', icon: 'home', lat: 1, lon: 2, radiusM: 300 } as const;
		const { field, tap } = await open({ lat: 1, lon: 2, place });
		await tap('work');
		expect(field.value).toBe('Home');
	});
});
