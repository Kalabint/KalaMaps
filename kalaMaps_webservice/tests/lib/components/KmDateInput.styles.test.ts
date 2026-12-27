import { describe, it, expect } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import KmDateInput from '$lib/components/KmDateInput.svelte';

// The calendar is a library's: its style is reached only through its variables and
// its own class names, and a wrong one of either fails without a word.
const root = path.resolve(__dirname, '../../..');
const own = readFileSync(path.join(root, 'src/lib/components/KmDateInput.svelte'), 'utf8');
const css = own.slice(own.indexOf('<style>')).replace(/\/\*[\s\S]*?\*\//g, '');
const lib = path.join(root, 'node_modules/date-picker-svelte/dist');

describe('KmDateInput style', () => {
	it('sets every variable the library reads', () => {
		const read = readdirSync(lib)
			.filter((f) => f.endsWith('.svelte'))
			.flatMap((f) => readFileSync(path.join(lib, f), 'utf8').match(/var\(--[\w-]+/g) ?? [])
			.map((v) => v.slice(4))
			// set by the library itself
			.filter((v) => v !== '--picker-left-position');
		expect(read).toContain('--date-picker-background');
		// --date-input-width is set in the markup (style:), the rest in the style block.
		for (const name of new Set(read)) expect(own).toMatch(new RegExp(`${name}(:|=)`));
	});

	it('has no rule for an element the field does not have', async () => {
		// jsdom has no Web Animations, which the calendar's fly-in asks for.
		Element.prototype.animate ??= () =>
			({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
		const { container } = render(KmDateInput, { value: new Date(2026, 4, 17, 9, 30) });
		const input = container.querySelector('input')!;
		input.focus();
		await fireEvent.focus(input);
		await tick();
		const selectors = [...css.matchAll(/:global\(((?:[^()]|\([^()]*\))*)\)/g)].map((m) => m[1]);
		expect(selectors.length).toBeGreaterThan(0);
		for (const selector of selectors) {
			const found = container.querySelector(selector.replace('::placeholder', ''));
			expect(found, selector).not.toBeNull();
		}
	});
});
