import { describe, it, expect, vi } from 'vitest';
import { writable } from 'svelte/store';
import { lazySheet } from '$lib/utils/lazySheet';

const Sheet = {};
const settle = () => new Promise((r) => setTimeout(r));

describe('lazySheet', () => {
	it('fetches nothing until asked, then once, and keeps the sheet', async () => {
		const wanted = writable<object | null>(null);
		const load = vi.fn(async () => ({ default: Sheet }));
		const sheet = lazySheet(wanted, load);
		let got: unknown;
		const stop = sheet.subscribe((s) => (got = s));
		await settle();
		expect(load).not.toHaveBeenCalled();
		expect(got).toBeNull();
		wanted.set({});
		await settle();
		expect(got).toBe(Sheet);
		wanted.set(null);
		wanted.set({});
		await settle();
		expect(load).toHaveBeenCalledOnce();
		expect(got).toBe(Sheet);
		stop();
	});

	it('hands a module that does not arrive to the reload', async () => {
		const lost = vi.fn();
		const sheet = lazySheet(writable({}), () => Promise.reject(new TypeError('lost')), lost);
		const stop = sheet.subscribe(() => {});
		await settle();
		expect(lost).toHaveBeenCalledOnce();
		stop();
	});
});
