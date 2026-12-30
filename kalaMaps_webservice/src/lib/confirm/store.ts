import { get, writable } from 'svelte/store';

/**
 * The app's own confirmation dialog, in place of the browser's confirm(). A page
 * awaits askConfirm(); ConfirmDialog (mounted once in the protected layout) shows
 * the open question and answers it. Like the notice bus, this module is the whole
 * seam: pages never import the dialog.
 */
export interface ConfirmQuestion {
	title: string;
	/** What happens on confirm. Line breaks are kept. */
	body: string;
	/** The confirm button's label, e.g. "Set History". */
	confirm: string;
	/** Red confirm button: the action deletes data. */
	danger?: boolean;
	/** The confirm button stays blocked this long after the dialog opens. */
	holdSeconds?: number;
	/**
	 * Plain links the dialog shows above its buttons, e.g. the export downloads the
	 * delete dialog offers before the destructive confirm. The browser follows them;
	 * the dialog stays open.
	 */
	links?: ConfirmLink[];
	/** Says what the links are for: before them, or above the list whose items have them. */
	linksTitle?: string;
	/** A line under the links that may still be on its way; it never rejects. */
	note?: Promise<string>;
	/** What the question is about, one per line, each with links of its own; scrolls when long. */
	items?: { label: string; links?: ConfirmLink[]; note?: Promise<string> }[];
}

export interface ConfirmLink {
	label: string;
	href: string;
}

export interface OpenQuestion extends ConfirmQuestion {
	answer: (ok: boolean) => void;
}

export const openQuestion = writable<OpenQuestion | null>(null);

/** Resolves true on confirm, false on cancel, Esc or a newer question replacing it. */
export function askConfirm(question: ConfirmQuestion): Promise<boolean> {
	get(openQuestion)?.answer(false);
	return new Promise((resolve) => {
		const q: OpenQuestion = {
			...question,
			answer: (ok) => {
				if (get(openQuestion) === q) openQuestion.set(null);
				resolve(ok);
			}
		};
		openQuestion.set(q);
	});
}
