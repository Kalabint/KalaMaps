/**
 * Marking drives in a list: what a list row needs of the page that owns the
 * marks (DriveMarks), and how a slide over rows changes them (applySweep).
 */

/** What a row list needs of the owner of the marks. */
export interface DriveMarks<T> {
	/** Whether a row shows as marked. */
	on: (d: T) => boolean;
	/** A tap on a row; the event carries the modifier keys. */
	tap: (d: T, e: MouseEvent) => void;
	/**
	 * A slide over rows (in the order the pointer reached them) marks them (on) or
	 * unmarks them; end: the pointer is up, and no rows with it is a cancelled slide.
	 */
	slide: (rows: T[], on: boolean, end: boolean) => void;
}

/**
 * The marks after a slide: the base with the swept rows moved or added at the
 * end, in the order swept (on), or without them. The last mark is the drive
 * Play replays, so a slide leaves its last row there. The marks never end up
 * empty: a slide that would empty them keeps the last of the base.
 */
export function applySweep<T extends { key: string }>(
	base: readonly T[],
	swept: readonly T[],
	on: boolean
): T[] {
	const hit = new Set(swept.map((m) => m.key));
	const rest = base.filter((m) => !hit.has(m.key));
	if (on) {
		const once = swept.filter((m, i) => swept.findIndex((s) => s.key === m.key) === i);
		return [...rest, ...once];
	}
	return rest.length || !base.length ? rest : [base[base.length - 1]];
}

/** What a tap on a row is: toggling it in the marks (a modifier key, or 2+ marked), else a plain pick. */
export function isToggleTap(
	e: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>,
	marked: number
): boolean {
	return e.ctrlKey || e.metaKey || e.shiftKey || marked > 1;
}

/**
 * A tap on a page that opens one row at a time (Statistics > Drives): the marks
 * after it, and the row that is open then. The open row follows the last mark.
 * A plain tap marks that row alone and opens it, or, on the row already open,
 * closes it and clears the marks; a toggling tap adds or removes the row, and
 * the marks never end up empty (applySweep).
 */
export function tapMarks<T extends { key: string }>(
	marks: readonly T[],
	m: T,
	e: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>,
	openKey: string | null
): { marks: T[]; open: T | null } {
	if (!isToggleTap(e, marks.length))
		return m.key === openKey ? { marks: [], open: null } : { marks: [m], open: m };
	const next = applySweep(marks, [m], !marks.some((x) => x.key === m.key));
	return { marks: next, open: next[next.length - 1] ?? null };
}
