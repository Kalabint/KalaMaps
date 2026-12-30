/** ParkedWatch as state: since when the given device stands, for the card and its page. */
import { ParkedWatch, type Parked } from '$lib/utils/parked';
import type { TraccarPosition } from '$lib/stores/shared';

export function watchParked(
	/** deviceRefKey of the device asked for; null = none. */
	device: () => string | null,
	position: () => Partial<TraccarPosition> | undefined,
	now: () => number
) {
	// An answer is read only under its own device.
	let answer = $state.raw<{ key: string; parked: Parked | null; moving: boolean } | null>(null);
	const stand = $derived(answer && answer.key === device() ? answer : null);
	let watch: ParkedWatch | null = null;
	$effect(() => {
		answer = null;
		const key = device();
		if (key === null) return;
		const w = (watch = new ParkedWatch(key, (p, moving) => (answer = { key, parked: p, moving })));
		w.ask();
		return () => {
			w.stop();
			watch = null;
		};
	});
	// After the effect above, so that the watch of a new device sees its position.
	$effect(() => {
		const at = position();
		watch?.see(at, now());
	});
	return {
		/** null while the answer is out. */
		get stand() {
			return stand;
		}
	};
}
