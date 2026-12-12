/**
 * The "Last N days" choice of a device's History segment. The window is stored per
 * device (baked in when set), while a click always sets the global length, so the
 * active segment shows the device's own days and the title says what a click does.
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
			days === globalDays
				? `Load the last ${globalDays} days and keep it at that`
				: `Switch to the last ${globalDays} days`
	};
}
