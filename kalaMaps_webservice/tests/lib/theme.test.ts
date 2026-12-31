import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import {
	applyMapLook,
	applyTheme,
	brightMode,
	cssColour,
	holdDarkMap,
	mapDark,
	themeVersion
} from '$lib/theme';

/** A prefers-color-scheme: dark query the test can flip. */
function fakeSystem(dark: boolean) {
	const listeners = new Set<() => void>();
	const query = {
		matches: dark,
		addEventListener: (_: string, f: () => void) => listeners.add(f),
		removeEventListener: (_: string, f: () => void) => listeners.delete(f)
	};
	vi.mocked(window.matchMedia).mockReturnValue(query as unknown as MediaQueryList);
	return {
		listeners,
		set(next: boolean) {
			query.matches = next;
			for (const f of listeners) f();
		}
	};
}

/** MutationObserver callbacks are microtasks. */
const observed = () => new Promise((r) => setTimeout(r));

beforeEach(() => applyTheme('dark'));
afterEach(() => delete document.documentElement.dataset.theme);

describe('applyTheme', () => {
	it('writes the root data-theme', () => {
		applyTheme('bright');
		expect(document.documentElement.getAttribute('data-theme')).toBe('bright');
	});
});

describe('themeVersion', () => {
	it('ticks when data-theme or the system changes the resolved mode, only then', async () => {
		const system = fakeSystem(true);
		let ticks = -1; // the subscription itself delivers once
		const stop = themeVersion.subscribe(() => ticks++);

		applyTheme('auto'); // still dark
		await observed();
		expect(ticks).toBe(0);

		system.set(false);
		expect(ticks).toBe(1);

		applyTheme('dark');
		await observed();
		expect(ticks).toBe(2);

		system.set(true); // the mode is fixed: the system does not matter
		system.set(false);
		expect(ticks).toBe(2);

		applyTheme('bright');
		await observed();
		expect(ticks).toBe(3);

		stop();
		expect(system.listeners.size).toBe(0);
		applyTheme('dark');
		await observed();
		expect(ticks).toBe(3);
	});

	it('keeps counting across subscriptions', async () => {
		fakeSystem(true);
		const before = get(themeVersion);
		const stop = themeVersion.subscribe(() => {});
		applyTheme('bright');
		await observed();
		stop();
		expect(get(themeVersion)).toBe(before + 1);
	});
});

describe('brightMode', () => {
	it('is the resolved mode, also after a change nobody heard', async () => {
		const system = fakeSystem(true);
		expect(get(brightMode)).toBe(false);
		applyTheme('auto');
		system.set(false);
		expect(get(brightMode)).toBe(true);
		let bright: boolean | null = null;
		const stop = brightMode.subscribe((b) => (bright = b));
		applyTheme('dark');
		await observed();
		expect(bright).toBe(false);
		stop();
	});
});

describe('mapDark', () => {
	afterEach(() => delete document.documentElement.dataset.map);

	it('follows the app until the map has a mode of its own', async () => {
		const system = fakeSystem(false);
		let dark: boolean | null = null;
		applyTheme('auto');
		const stop = mapDark.subscribe((d) => (dark = d));
		expect(dark).toBe(false);
		system.set(true);
		expect(dark).toBe(true);
		applyMapLook('bright');
		await observed();
		expect(dark).toBe(false);
		applyTheme('bright');
		applyMapLook('dark');
		await observed();
		expect(dark).toBe(true);
		applyMapLook('app');
		await observed();
		expect(dark).toBe(false);
		stop();
		expect(system.listeners.size).toBe(0);
	});

	it('is held dark while anything holds it, then follows the preference again', async () => {
		fakeSystem(false);
		applyMapLook('bright');
		await observed();
		let dark: boolean | null = null;
		const stop = mapDark.subscribe((d) => (dark = d));
		const first = holdDarkMap();
		const second = holdDarkMap();
		expect(dark).toBe(true);
		first();
		first(); // released once, however often it is called
		expect(dark).toBe(true);
		second();
		expect(dark).toBe(false);
		stop();
	});
});

// jsdom resolves neither var() nor light-dark(): only the probe handling is checked here.
describe('cssColour', () => {
	it('reads the computed colour of a probe inside the element and removes it', () => {
		const host = document.createElement('div');
		document.body.appendChild(host);
		const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((probe) => {
			expect(probe.parentElement).toBe(host);
			expect((probe as HTMLElement).style.color).toBe('var(--km-accent)');
			return { color: 'rgb(1, 2, 3)' } as CSSStyleDeclaration;
		});
		expect(cssColour('--km-accent', host)).toBe('rgb(1, 2, 3)');
		expect(spy).toHaveBeenCalledOnce();
		expect(host.children).toHaveLength(0);
		spy.mockRestore();
		host.remove();
	});
});
