/** One POST to a target an administrator set up. */
import type { Outgoing } from './text';

const TIMEOUT_MS = 10_000;
const ANSWER_MAX = 500;

export interface Answer {
	ok: boolean;
	/** null when nothing answered. */
	status: number | null;
	/** The start of the answer, or why there is none. */
	text: string;
}

export async function send(o: Outgoing): Promise<Answer> {
	try {
		const res = await fetch(o.url, {
			method: 'POST',
			headers: o.headers,
			body: o.body,
			// A redirect would carry the token to an address nobody entered.
			redirect: 'manual',
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		let text = '';
		const reader = res.body?.getReader();
		if (reader) {
			const decoder = new TextDecoder();
			while (text.length < ANSWER_MAX) {
				const { done, value } = await reader.read();
				if (done) break;
				text += decoder.decode(value, { stream: true });
			}
			await reader.cancel().catch(() => {});
		}
		return { ok: res.ok, status: res.status, text: text.slice(0, ANSWER_MAX) };
	} catch (e) {
		const cause = e instanceof Error && e.cause instanceof Error ? `: ${e.cause.message}` : '';
		return { ok: false, status: null, text: e instanceof Error ? e.message + cause : String(e) };
	}
}
