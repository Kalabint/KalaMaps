// Debounce a burst of camera-move events into one refine — but fire at least
// every `maxWaitMs`. Without the max-wait, a FOLLOWING camera loads no viewport
// detail at all: the follow loop drives the map with `jumpTo` on every animation
// frame and MapLibre fires `moveend` synchronously per call (~60/s), so a plain
// debounce timer is reset ~60 times a second and never elapses. Measured on
// /tripshare: 12 s of following produced only the zoom-4 overview poll, while a
// single manual drag immediately produced zoom 14. The max-wait guarantees a
// refine mid-burst; the extra mid-burst calls are cheap because the loader's
// covered-check makes a refine over an already-loaded span a no-op.
//
// Shared by /trip-replay and /tripshare so the two `moveend` handlers can't
// drift (trip-replay carried a plain debounce and starved while following).
export interface BurstDebounce {
	/** Call on each event; runs `fn` once the burst quiesces or the max-wait hits. */
	schedule(): void;
	/** Drop any pending run (page teardown). */
	cancel(): void;
}

export function createBurstDebounce(
	fn: () => void,
	debounceMs = 300,
	maxWaitMs = 700
): BurstDebounce {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let lastRun = 0;
	const run = () => {
		timer = null;
		lastRun = Date.now();
		fn();
	};
	return {
		schedule() {
			if (timer) clearTimeout(timer);
			// A continuous move-burst never lets the debounce elapse — force a run once
			// the max-wait has passed since the last one (lastRun 0 → first call runs).
			if (Date.now() - lastRun >= maxWaitMs) {
				run();
				return;
			}
			timer = setTimeout(run, debounceMs);
		},
		cancel() {
			if (timer) {
				clearTimeout(timer);
				timer = null;
			}
		}
	};
}
