/** A day's share of the longest day as a Turbo position: clear of the ends, which vanish on a ground. */
export const calendarShade = (t: number) => 0.12 + 0.76 * Math.max(0, Math.min(1, t));
