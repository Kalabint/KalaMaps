import { turboColor, SPEED_SCALE_KMH } from '$lib/utils/colormap';

/**
 * Turbo for a speed, its dark end lifted towards white: crawling traffic has to show on
 * the darkened map.
 */
export function flowColor(kmh: number): [number, number, number] {
	const [r, g, b] = turboColor(kmh / SPEED_SCALE_KMH);
	const luma = 0.3 * r + 0.55 * g + 0.15 * b;
	const lift = Math.max(0, (150 - luma) / 150) * 0.55;
	return [r, g, b].map((c) => Math.round(c + (255 - c) * lift)) as [number, number, number];
}
