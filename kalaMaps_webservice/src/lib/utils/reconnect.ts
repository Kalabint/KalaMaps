// Waits for the app to answer again, then loads the address the user was going to.
// It has to be a full load: a failed import() stays failed for the life of the document.

export const RETRY_PAUSES_MS = [2000, 4000, 8000, 15000];
const PROBE_TIMEOUT_MS = 10000;
// Kept across the full load: a page that fails again goes on with longer pauses.
const STORE_KEY = 'km.reconnect.tries';

function readTries(): number {
	try {
		return Number(sessionStorage.getItem(STORE_KEY)) || 0;
	} catch {
		return 0;
	}
}

function writeTries(tries: number): void {
	try {
		sessionStorage.setItem(STORE_KEY, String(tries));
	} catch {
		// storage blocked: the pauses start over after a load
	}
}

/** A page has loaded: the next failure starts with the shortest pause. */
export function forgetRetries(): void {
	try {
		sessionStorage.removeItem(STORE_KEY);
	} catch {
		// storage blocked: nothing was kept
	}
}

async function probeApp(): Promise<boolean> {
	const abort = new AbortController();
	const timeout = setTimeout(() => abort.abort(), PROBE_TIMEOUT_MS);
	try {
		const res = await fetch('/_app/version.json', { cache: 'no-store', signal: abort.signal });
		return res.ok;
	} finally {
		clearTimeout(timeout);
	}
}

function loadAddress(href: string): void {
	// assigning the current address would only scroll if it has a #fragment
	if (href === location.href) location.reload();
	else location.assign(href);
}

export function startReconnect(target: string, load: (href: string) => void = loadAddress) {
	let tries = readTries();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let busy = false;
	let done = false;

	function schedule() {
		clearTimeout(timer);
		const pause = RETRY_PAUSES_MS[Math.min(tries, RETRY_PAUSES_MS.length - 1)];
		timer = setTimeout(() => void attempt(true), pause);
	}

	// Only the timer's own tries lengthen the pause, so that tapping the button or
	// switching apps does not push the next automatic try further away.
	async function attempt(timed: boolean) {
		if (busy || done) return;
		busy = true;
		clearTimeout(timer);
		const answered = await probeApp().catch(() => false);
		busy = false;
		if (done) return;
		if (answered || timed) writeTries(++tries);
		if (answered) {
			stop();
			load(target);
		} else {
			schedule();
		}
	}

	const retry = () => void attempt(false);
	const onVisible = () => {
		if (document.visibilityState === 'visible') retry();
	};

	function stop() {
		done = true;
		clearTimeout(timer);
		window.removeEventListener('online', retry);
		document.removeEventListener('visibilitychange', onVisible);
	}

	window.addEventListener('online', retry);
	document.addEventListener('visibilitychange', onVisible);
	schedule();

	return { retry, stop };
}
