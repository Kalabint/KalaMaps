// A request that got no answer, as each browser engine words it. A server that
// answers with an error never gets here: SvelteKit turns it into an HttpError.
const LOST = [
	// import() of a page module: Chromium, Firefox, Safari
	/^Failed to fetch dynamically imported module/,
	/^error loading dynamically imported module/,
	/^Importing a module script failed/,
	// fetch(): Chromium (may add the host), Firefox, Safari
	/^Failed to fetch( \(.*\))?$/,
	/^NetworkError when attempting to fetch resource/,
	/^Load failed( \(.*\))?$/,
	// the answer breaking off while its body is read: Chromium, Firefox
	/^network error$/,
	/^Error in input stream$/
];

/** Vite's own error when the stylesheet of a page module does not arrive. */
const LOST_CSS = /^Unable to preload CSS for /;

export function isConnectionLost(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	if (LOST_CSS.test(error.message)) return true;
	return error instanceof TypeError && LOST.some((pattern) => pattern.test(error.message));
}
