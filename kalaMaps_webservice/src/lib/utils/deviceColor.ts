/**
 * A fixed colour per device. Devices registered with setDeviceOrder take hues
 * spaced by the golden angle over their sorted keys, lightness alternating
 * 0.55 / 0.7; any other device hashes its key onto the same wheel. The user's
 * device list is the same on every page, so each device keeps its colour.
 * A user's own colour (the `deviceLooks` preference) is a slot of SWATCHES and
 * wins over both; setOwnColors takes them, and every consumer reads through here.
 */
import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';

const GOLDEN = 0.618033988749895;

/** FNV-1a, 32 bit. */
function hash(s: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
	const k = (n: number) => (n + h * 12) % 12;
	const a = s * Math.min(l, 1 - l);
	const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
	return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

const autoAt = (i: number) => hslToRgb((i * GOLDEN) % 1, 0.85, i % 2 ? 0.7 : 0.55);

/** How many of the automatic colours a user chooses from. */
export const SWATCH_COUNT = 8;
const SWATCHES = Array.from({ length: SWATCH_COUNT }, (_, i) => autoAt(i));

const cache = new Map<string, [number, number, number]>();
let own = new Map<string, number>();
let order = new Map<string, number>();

export function setDeviceOrder(refs: DeviceRef[]): void {
	const keys = [...new Set(refs.map(deviceRefKey))].sort();
	if (keys.length === order.size && keys.every((k, i) => order.get(k) === i)) return;
	order = new Map(keys.map((k, i) => [k, i]));
	cache.clear();
}

/** Replaces every own colour: on the server, one render must not keep another user's. */
export function setOwnColors(looks: Record<string, { color?: number }>): void {
	own = new Map(
		Object.entries(looks).flatMap(([key, l]) => (l.color === undefined ? [] : [[key, l.color]]))
	);
}

/** Differs whenever an own colour does: for what caches drawn colours. */
export function ownColorsStamp(): string {
	return [...own].join(';');
}

function autoRgb(ref: DeviceRef): [number, number, number] {
	const key = deviceRefKey(ref);
	let c = cache.get(key);
	if (!c) {
		const i = order.get(key);
		c = i === undefined ? hslToRgb((hash(key) * GOLDEN) % 1, 0.85, 0.55) : autoAt(i);
		cache.set(key, c);
	}
	return c;
}

export function deviceRgb(ref: DeviceRef): [number, number, number] {
	const slot = own.get(deviceRefKey(ref));
	return slot === undefined ? autoRgb(ref) : SWATCHES[slot];
}

const css = ([r, g, b]: [number, number, number]) => `rgb(${r}, ${g}, ${b})`;

export function deviceCss(ref: DeviceRef): string {
	return css(deviceRgb(ref));
}

export interface Swatch {
	/** The slot choosing it stores; null where only the automatic colour is this one. */
	slot: number | null;
	auto: boolean;
	css: string;
}

/**
 * The choices for one device, its automatic colour always among them. Where that
 * is none of SWATCHES it takes the place of one, never of the user's own.
 */
export function swatches(ref: DeviceRef, chosen: number | undefined): Swatch[] {
	const auto = css(autoRgb(ref));
	const list: Swatch[] = SWATCHES.map((c, slot) => ({ slot, auto: css(c) === auto, css: css(c) }));
	if (list.some((s) => s.auto)) return list;
	let at = (order.get(deviceRefKey(ref)) ?? SWATCH_COUNT - 1) % SWATCH_COUNT;
	if (at === chosen) at = (at + 1) % SWATCH_COUNT;
	list[at] = { slot: null, auto: true, css: auto };
	return list;
}
