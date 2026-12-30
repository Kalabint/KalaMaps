/**
 * When the Passes tab's device list folds, so that the results below it are in
 * view. Only two moments decide it, entering the tool and a spot click; in
 * between the fold is the user's own.
 */
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { selectedDevices } from '$lib/stores/devices';
import { passesMode } from '$lib/stores/ui';

/**
 * Each time Passes turns on: open only when no device is selected (a pick is
 * needed first). The selection is read then and not followed, so ticking devices
 * never folds the list. Returns the unsubscribe.
 */
export function watchPassesEntry(setOpen: (open: boolean) => void): () => void {
	return passesMode.subscribe((on) => {
		if (on) setOpen(get(selectedDevices).length === 0);
	});
}

/**
 * A spot click folds the list and brings the result count into view. With no
 * device selected neither happens: the list above is what is needed next.
 */
export async function afterSpotClick(fold: () => void): Promise<void> {
	if (get(selectedDevices).length === 0) return;
	fold();
	await tick();
	revealSummary(document.querySelector('.passes .sum'));
}

/**
 * Brings `summary` to the top of its panel's scroller if it is out of view.
 * Only that scroller moves (scrollIntoView would move the ancestors too). Its
 * bottom padding lies under the fixed menu, so it does not count as view.
 */
export function revealSummary(summary: Element | null): void {
	const scroller = summary?.closest('.tab-panel');
	if (!summary || !scroller) return;
	const at = summary.getBoundingClientRect();
	const view = scroller.getBoundingClientRect();
	const covered = parseFloat(getComputedStyle(scroller).paddingBottom) || 0;
	if (at.top < view.top || at.bottom > view.bottom - covered)
		scroller.scrollTop += at.top - view.top;
}
