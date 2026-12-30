/**
 * The "Last N days" choice of a device's History segment. The window is stored per
 * device (baked in when set), while a click always sets the global length. The active
 * segment therefore shows the device's own days and is inert (a click would shrink it
 * to the global N); only an inactive segment sets coverage.
 */
export interface WindowChoice {
	label: string;
	title: string;
}

export function windowChoice(
	coverage: string,
	deviceDays: number | null | undefined,
	globalDays: number
): WindowChoice {
	const days = coverage === 'window' && deviceDays ? deviceDays : globalDays;
	return {
		label: `Last ${days} days`,
		title:
			coverage === 'window'
				? `This device keeps the last ${days} days`
				: `Load the last ${globalDays} days and keep it at that`
	};
}

/** A click on the segment that is already active changes nothing. */
export function shouldSetCoverage(current: string, clicked: string): boolean {
	return current !== clicked;
}
