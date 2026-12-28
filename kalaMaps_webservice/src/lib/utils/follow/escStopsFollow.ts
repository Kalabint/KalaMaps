/**
 * Escape stops a camera follow, when nothing else took the press: what closes on
 * Escape marks the event with preventDefault. Returns the removal.
 */
const TEXT_FIELD =
	'textarea, [contenteditable]:not([contenteditable="false"]), ' +
	'input:not([type="range"], [type="checkbox"], [type="radio"], [type="button"])';

export function escStopsFollow(following: () => boolean, stop: () => void): () => void {
	const onKey = (e: KeyboardEvent) => {
		// A held key would close one thing per repeat.
		if (e.key !== 'Escape' || e.repeat || e.defaultPrevented || !following()) return;
		if (e.target instanceof Element && e.target.matches(TEXT_FIELD)) return;
		// A modal dialog closes by itself, after this event.
		if (document.querySelector('dialog[open]')) return;
		// Window listeners added later than this one still have their say.
		setTimeout(() => {
			if (!e.defaultPrevented) stop();
		});
	};
	window.addEventListener('keydown', onKey);
	return () => window.removeEventListener('keydown', onKey);
}
