/**
 * Conversions between the calendar field (KmDateInput, a Date) and the text the
 * rest of the app speaks: job params and the users form read a local YYYY-MM-DD day,
 * the share-link forms post an ISO instant.
 */

/** Latest pickable date where a field wants a far ceiling rather than the library's "end of this year". */
export const DATE_CEILING = new Date(2100, 11, 31, 23, 59, 59, 999);

/** The picked local day as YYYY-MM-DD, "" for none. Local getters: toISOString would shift the day. */
export function localDayText(d: Date | null | undefined): string {
	if (!d || isNaN(d.getTime())) return '';
	const p = (n: number) => String(n).padStart(2, '0');
	return `${String(d.getFullYear()).padStart(4, '0')}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Local midnight of a YYYY-MM-DD day; null for an empty or malformed value. */
export function dateFromDayText(day: string | null | undefined): Date | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((day ?? '').trim());
	if (!m) return null;
	const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	return d.getMonth() === Number(m[2]) - 1 ? d : null;
}

/** The picked instant as an ISO string, "" for none. */
export function isoText(d: Date | null | undefined): string {
	return d && !isNaN(d.getTime()) ? d.toISOString() : '';
}

/** A stored ISO instant as a Date; null for empty or unparseable. */
export function dateFromIso(iso: string | null | undefined): Date | null {
	if (!iso) return null;
	const d = new Date(iso);
	return isNaN(d.getTime()) ? null : d;
}

/** Local 00:00:00.000 of the day of d. */
export function startOfDay(d: Date): Date {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Local 23:59:59.999 of the day of d. */
export function endOfDay(d: Date): Date {
	return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

export interface PickerRect {
	top: number;
	bottom: number;
	left: number;
}

/**
 * Where a fixed-position calendar goes (viewport coordinates): under its input if it
 * fits, else above it, else pinned to the top edge; left edge on the input's, pulled
 * back so the calendar stays on screen.
 */
export function placePicker(
	input: PickerRect,
	picker: { width: number; height: number },
	viewport: { width: number; height: number },
	gap = 4
): { top: number; left: number } {
	let top = input.bottom + gap;
	if (top + picker.height + gap > viewport.height) {
		const above = input.top - picker.height - gap;
		top = above >= gap ? above : gap;
	}
	const left = Math.max(gap, Math.min(input.left, viewport.width - picker.width - gap));
	return { top, left };
}
