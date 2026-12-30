// What a device's two exports hold: the figures' shape and their wording, for the delete
// dialog and for the file's own description.
import { shortCount, type PointCount } from '$lib/utils/pointCount';

/** A stretch of which only thinned positions are stored: ISO times, null for an open end. */
export interface ThinnedOnly {
	from: string | null;
	to: string | null;
}

export interface ExportFigures {
	all: PointCount;
	thinned: PointCount;
	/** Oldest first; empty where every raw position is there. */
	gaps: ThinnedOnly[];
}

/** Stretches named one by one; with more, the time they lie in. */
const NAMED = 3;

function when({ from, to }: ThinnedOnly, day: (iso: string) => string): string {
	if (from === null) return `before ${day(to!)}`;
	if (to === null) return `since ${day(from)}`;
	const [a, b] = [day(from), day(to)];
	return a === b ? `on ${a}` : `from ${a} to ${b}`;
}

/** `gaps` is not empty. */
export function thinnedOnlyText(gaps: ThinnedOnly[], day: (iso: string) => string): string {
	const first = gaps[0];
	const last = gaps[gaps.length - 1];
	if (first.from === null && first.to === null) return 'Only thinned positions are stored.';
	let times: string;
	if (gaps.length <= NAMED) {
		const named = gaps.map((g) => when(g, day));
		const end = named.pop()!;
		times = named.length ? `${named.join(', ')} and ${end}` : end;
	} else if (first.from === null || last.to === null) {
		const bound =
			first.from === null && last.to === null
				? ''
				: `${when({ from: last.to === null ? first.from : null, to: last.to }, day)}, `;
		times = `${bound}in places,`;
	} else {
		times = `between ${day(first.from)} and ${day(last.to)}, in places,`;
	}
	return (
		`${times[0].toUpperCase()}${times.slice(1)} only thinned positions are stored: ` +
		'there the points lie further apart.'
	);
}

/** The dialog's line: how many positions each export holds, and what is missing. */
export function exportText(f: ExportFigures, day: (iso: string) => string): string {
	const amount = (c: PointCount) =>
		c.n === 0 ? 'none' : `${c.kind === 'atLeast' ? 'at least' : 'about'} ${shortCount(c.n)}`;
	const counts = `All positions: ${amount(f.all)}. Thinned: ${amount(f.thinned)}.`;
	return f.gaps.length ? `${counts} ${thinnedOnlyText(f.gaps, day)}` : counts;
}
