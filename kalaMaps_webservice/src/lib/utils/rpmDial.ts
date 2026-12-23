/**
 * Whether the RPM dial shows, live and replay, fed one sample at a time. Some
 * trackers send rpm with every row and never an ignition, and a row may lack
 * the rpm: the dial is held across such rows so that it does not flicker.
 */

/** How far, in fix time, a row may be from the last running one and still keep the dial. */
export const RPM_HOLD_MS = 10_000;

export interface RpmSample {
	/** Fix time, epoch ms. */
	t: number;
	rpm: number | null;
	/** null: not sent, which is unknown rather than off. */
	ignition: boolean | null;
}

export interface RpmDial {
	show: boolean;
	/** The reading to draw while shown. */
	rpm: number | null;
	/** Fix time of the last sample handled. */
	t: number;
	/** Fix time of the last running sample; null: nothing to hold. */
	ranAt: number | null;
}

/** The state before the first sample, and again for another device. */
export const RPM_DIAL_START: RpmDial = { show: false, rpm: null, t: -Infinity, ranAt: null };

/**
 * The state after one more sample. `live` drops a sample older than the last one,
 * as sockets deliver late rows; a replay goes back on purpose.
 */
export function rpmDialStep(prev: RpmDial, sample: RpmSample, live: boolean): RpmDial {
	const { t, rpm, ignition } = sample;
	if (live && t < prev.t) return prev;
	// Without an ignition only a turning engine counts: 0 rpm alone says nothing.
	const runs = rpm !== null && (ignition === true || (ignition === null && rpm > 0));
	const ranAt = runs ? t : prev.ranAt;
	// Either direction, so that a scrub far away starts anew.
	if (ignition === false || ranAt === null || Math.abs(t - ranAt) > RPM_HOLD_MS) {
		return { show: false, rpm: prev.rpm, t, ranAt: null };
	}
	return { show: true, rpm: rpm ?? prev.rpm, t, ranAt };
}
