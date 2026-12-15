/**
 * When the map's loading indicator should be drawn: not for a load that ends
 * before anyone could have seen it, and not cut off the moment one does. The
 * gate holds no clock of its own — every time is handed in and the answer comes
 * back with the next time to ask — so a test can walk the clock and the store
 * that drives it only has to keep one timer.
 */

/** A load shorter than this is not worth showing anything for. */
export const SHOW_AFTER_MS = 300;
/** How long the indicator stays up after it has been shown. */
export const HOLD_MS = 400;

/**
 * `since`: when the load being waited on began. `shownAt`: when the indicator
 * went up. Both null: nothing to wait for and nothing drawn.
 */
export type LoadGate = { since: number | null; shownAt: number | null };

/** Nothing loading and nothing drawn. */
export const IDLE_LOAD: LoadGate = { since: null, shownAt: null };

export type LoadStep = {
	/** Hand this back in as the gate of the next step. */
	gate: LoadGate;
	visible: boolean;
	/** When the answer could change with nothing happening; null while it cannot. */
	retryAt: number | null;
};

/**
 * What the gate says with `loading` true or false at `now`.
 *
 * A load that ends within SHOW_AFTER_MS of starting never shows, so a tile that
 * comes back quickly draws nothing; one that ends within HOLD_MS of the
 * indicator going up keeps it up until then, so the last of a load is not cut
 * off mid-flight. While it is up a load may stop and start again without the
 * indicator blinking.
 */
export function stepLoad(gate: LoadGate, loading: boolean, now: number): LoadStep {
	if (!loading) {
		if (gate.shownAt === null) return { gate: IDLE_LOAD, visible: false, retryAt: null };
		const held = gate.shownAt + HOLD_MS;
		return now < held
			? { gate, visible: true, retryAt: held }
			: { gate: IDLE_LOAD, visible: false, retryAt: null };
	}
	// Up already: what a load that flickers off and on again leaves drawn.
	if (gate.shownAt !== null) return { gate, visible: true, retryAt: null };
	const since = gate.since ?? now;
	const wait = since + SHOW_AFTER_MS;
	return now < wait
		? { gate: { since, shownAt: null }, visible: false, retryAt: wait }
		: { gate: { since, shownAt: now }, visible: true, retryAt: null };
}
