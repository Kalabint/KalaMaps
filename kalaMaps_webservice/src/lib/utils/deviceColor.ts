/**
 * A fixed colour per device. Devices registered with setDeviceOrder take hues
 * spaced by the golden angle over their sorted keys, lightness alternating
 * 0.55 / 0.7; any other device hashes its key onto the same wheel. The user's
 * device list is the same on every page, so each device keeps its colour.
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

const cache = new Map<string, [number, number, number]>();
let order = new Map<string, number>();

export function setDeviceOrder(refs: DeviceRef[]): void {
	const keys = [...new Set(refs.map(deviceRefKey))].sort();
	if (keys.length === order.size && keys.every((k, i) => order.get(k) === i)) return;
	order = new Map(keys.map((k, i) => [k, i]));
	cache.clear();
}

export function deviceRgb(ref: DeviceRef): [number, number, number] {
	const key = deviceRefKey(ref);
	let c = cache.get(key);
	if (!c) {
		const i = order.get(key);
		c =
			i === undefined
				? hslToRgb((hash(key) * GOLDEN) % 1, 0.85, 0.55)
				: hslToRgb((i * GOLDEN) % 1, 0.85, i % 2 ? 0.7 : 0.55);
		cache.set(key, c);
	}
	return c;
}

export function deviceCss(ref: DeviceRef): string {
	const [r, g, b] = deviceRgb(ref);
	return `rgb(${r}, ${g}, ${b})`;
}
