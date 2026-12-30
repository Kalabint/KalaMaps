// Pure decisions on a device's drive list against a loaded replay window.

interface FeedLike {
	drives: { startedAt: number; endedAt: number }[];
	done: boolean;
	err: string | null;
}

/**
 * Drives of the feed inside [from, to], or null while the list does not yet
 * cover the window. The list pages newest first from the end of its own range
 * and starts as an empty, not-done feed (or no feed at all), so "no drives"
 * is only an answer once the list is done or has reached back past `from`
 * (or already holds two in the window).
 */
export function drivesInWindow(
	feed: FeedLike | undefined,
	from: number,
	to: number
): number | null {
	if (!feed || feed.err) return null;
	const n = feed.drives.filter((d) => d.startedAt < to && d.endedAt > from).length;
	// Two inside the window are an answer already: more pages can only add.
	const covered = feed.done || n > 1 || feed.drives.some((d) => d.startedAt <= from);
	return covered ? n : null;
}

/**
 * Whether the strip's Route analysis segment is a link: it opens ONE trip, so
 * not for a loaded range, several play windows, or more than one drive; and not
 * while the drive count is unknown (null).
 */
export function routeAnalysisLinked(o: {
	range: boolean;
	playWindows: number;
	drives: number | null;
}): boolean {
	return !o.range && o.playWindows <= 1 && o.drives !== null && o.drives <= 1;
}
