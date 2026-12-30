/** The nearest ancestor that scrolls vertically; none means the window does. */
function scroller(el: HTMLElement): HTMLElement | null {
	for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
		if (p.scrollHeight - p.clientHeight > 1 && /auto|scroll/.test(getComputedStyle(p).overflowY))
			return p;
	}
	return null;
}

/**
 * Bring an opened card into view: centred if it fits, else its top edge. A card in a table
 * row is centred together with the row above it when both fit. Nothing moves when the card
 * is already fully in view.
 */
export function reveal(card: HTMLElement): void {
	if (!card.isConnected) return;
	const box = scroller(card);
	const port = box?.getBoundingClientRect();
	const viewTop = Math.max(port?.top ?? 0, 0);
	const viewBottom = Math.min(port?.bottom ?? window.innerHeight, window.innerHeight);
	const height = viewBottom - viewTop;
	const { top, bottom } = card.getBoundingClientRect();
	if (top >= viewTop && bottom <= viewBottom) return;
	const row = card.closest('tr')?.previousElementSibling?.getBoundingClientRect();
	const from = row && bottom - row.top <= height ? row.top : top;
	const delta =
		bottom - from <= height ? (from + bottom - viewTop - viewBottom) / 2 : top - viewTop;
	(box ?? window).scrollBy({ top: delta });
}
