import { formatDistanceToNow } from 'date-fns';

/**
 * Relative to the VIEWER's clock (Date.now). Anything within 30 s, or ahead of the clock
 * (a fresh fix when the viewing OS lags slightly), is "just now", so it never reads as
 * the future.
 */
export function ago(iso: string): string {
	if (Date.now() - new Date(iso).getTime() < 30_000) return 'just now';
	return formatDistanceToNow(new Date(iso), { addSuffix: true });
}
