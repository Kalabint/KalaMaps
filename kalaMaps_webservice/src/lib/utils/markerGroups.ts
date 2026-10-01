/** A marker's position on screen, px. */
export interface ScreenPoint {
	id: number;
	x: number;
	y: number;
}

/**
 * Greedy screen-space groups: in id order, each ungrouped point takes every
 * other ungrouped point within `px` of it. Points in `alone` are never grouped.
 * Every point comes back exactly once; a single point is a group of one.
 */
export function groupPoints(points: ScreenPoint[], px: number, alone: Set<number>): number[][] {
	const sorted = [...points].sort((a, b) => a.id - b.id);
	const taken = new Set<number>();
	const out: number[][] = [];
	for (const p of sorted) {
		if (taken.has(p.id)) continue;
		taken.add(p.id);
		const group = [p.id];
		if (!alone.has(p.id)) {
			for (const q of sorted) {
				if (taken.has(q.id) || alone.has(q.id)) continue;
				if ((q.x - p.x) ** 2 + (q.y - p.y) ** 2 <= px * px) {
					taken.add(q.id);
					group.push(q.id);
				}
			}
		}
		out.push(group);
	}
	return out;
}
