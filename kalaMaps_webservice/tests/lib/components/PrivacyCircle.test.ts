import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PrivacyCircle from '$lib/components/PrivacyCircle.svelte';

vi.mock('$lib/utils/mapInit', () => ({ createKalaMap: vi.fn(() => null) }));
vi.mock('$lib/stores/places', async () => {
	const { readable } = await import('svelte/store');
	return { places: readable([{ id: 1, name: 'Home', icon: 'home', lat: 10, lon: 20 }]) };
});

afterEach(cleanup);

const fallback = { latitude: 1, longitude: 2 };
const circle = { lat: 3, lon: 4, radiusM: 800 };
const open = (held: typeof circle | null) => {
	const save = vi.fn(async () => true);
	const view = render(PrivacyCircle, { circle: held, fallback, save });
	const tap = (name: string) => fireEvent.click(view.getByRole('button', { name }));
	const has = (name: string) => view.queryByRole('button', { name }) !== null;
	return { ...view, save, tap, has };
};

describe('PrivacyCircle', () => {
	it('unset: offers Set, which opens a new circle of 500 m at the home place', async () => {
		const v = open(null);
		expect([v.has('Set'), v.has('Change'), v.has('Remove')]).toEqual([true, false, false]);
		await v.tap('Set');
		await v.tap('Save');
		expect(v.save).toHaveBeenCalledWith({ privacyCircle: { lat: 10, lon: 20, radiusM: 500 } });
	});

	it('set: shows the radius, removes the circle', async () => {
		const v = open(circle);
		expect(v.container.textContent).toContain('Radius 800 m');
		expect(v.has('Set')).toBe(false);
		await v.tap('Remove');
		expect(v.save).toHaveBeenCalledWith({ privacyCircle: null });
	});

	it('editing: the slider sets the radius, Cancel stores nothing', async () => {
		const v = open(circle);
		await v.tap('Change');
		expect(v.getByText(/Its edge can be made out/)).toBeTruthy();
		await fireEvent.input(v.getByRole('slider'), { target: { value: '1200' } });
		await v.tap('Save');
		expect(v.save).toHaveBeenCalledWith({ privacyCircle: { ...circle, radiusM: 1200 } });
		await waitFor(() => expect(v.has('Change')).toBe(true));
		await v.tap('Change');
		await v.tap('Cancel');
		expect(v.save).toHaveBeenCalledTimes(1);
	});
});
