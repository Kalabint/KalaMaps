/**
 * The page side of the `theme` preference. The mode is the root's `data-theme`, written
 * by the server (hooks.server.ts); the colours follow from it in CSS. Canvas code, which
 * CSS does not reach, repaints on `themeVersion` and reads its colours with `cssColour`.
 */

import { derived, readable, writable } from 'svelte/store';
import type { MapLook, Theme } from '$lib/userPrefs';

const SYSTEM_DARK = '(prefers-color-scheme: dark)';

/** Switches the loaded page. The root layout calls it, following the page data. */
export function applyTheme(t: Theme): void {
	document.documentElement.dataset.theme = t;
}

function resolvedMode(system: MediaQueryList): 'dark' | 'bright' {
	const t = document.documentElement.dataset.theme;
	if (t === 'auto') return system.matches ? 'dark' : 'bright';
	return t === 'bright' ? 'bright' : 'dark';
}

export function applyMapLook(look: MapLook): void {
	document.documentElement.dataset.map = look;
}

/** The `mapLook` preference, else the mode. */
const preferredDark = readable(false, (set) => {
	if (typeof document === 'undefined') return;
	const system = window.matchMedia(SYSTEM_DARK);
	const check = () => {
		const look = document.documentElement.dataset.map;
		set(look === 'dark' || (look !== 'bright' && resolvedMode(system) === 'dark'));
	};
	check();
	const observer = new MutationObserver(check);
	observer.observe(document.documentElement, { attributeFilter: ['data-theme', 'data-map'] });
	system.addEventListener('change', check);
	return () => {
		observer.disconnect();
		system.removeEventListener('change', check);
	};
});

const darkHolds = writable(0);

/** Draws the maps dark until the returned call, whatever the preference: for an overlay of light. */
export function holdDarkMap(): () => void {
	darkHolds.update((n) => n + 1);
	let held = true;
	return () => {
		if (!held) return;
		held = false;
		darkHolds.update((n) => n - 1);
	};
}

/** Whether the base map is drawn dark (mapPalette.ts): held so, else as preferred. */
export const mapDark = derived([preferredDark, darkHolds], ([preferred, holds]) => {
	return preferred || holds > 0;
});

let version = 0;

/** Counts up each time the resolved mode (dark or bright) changes. */
export const themeVersion = readable(version, (set) => {
	if (typeof document === 'undefined') return;
	const system = window.matchMedia(SYSTEM_DARK);
	let mode = resolvedMode(system);
	const check = () => {
		const next = resolvedMode(system);
		if (next === mode) return;
		mode = next;
		set(++version);
	};
	const observer = new MutationObserver(check);
	observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
	system.addEventListener('change', check);
	return () => {
		observer.disconnect();
		system.removeEventListener('change', check);
	};
});

/** Whether the app is drawn bright, for canvas pixels that differ by more than a token. */
export const brightMode = derived(
	themeVersion,
	() => typeof document !== 'undefined' && resolvedMode(window.matchMedia(SYSTEM_DARK)) === 'bright'
);

/**
 * A `--km-*` token as `rgb(...)`, as it applies at `el`. getPropertyValue returns the
 * unresolved `light-dark(...)` text, so a probe element's computed `color` resolves it.
 */
export function cssColour(name: string, el: Element = document.body): string {
	const probe = document.createElement('span');
	probe.style.color = `var(${name})`;
	el.appendChild(probe);
	const colour = getComputedStyle(probe).color;
	probe.remove();
	return colour;
}
