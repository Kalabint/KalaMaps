import { fupostaConfig } from '$lib/server/config';
import { json, error } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { requireStatsAccess } from '$lib/server/security/permissions';

/**
 * Shared fuposta proxy: the four /api/* endpoints that forward to the Python
 * stats service are the same handler — validate params, build the upstream
 * URL, forward, pass upstream errors through with their status, 502 when the
 * service is unreachable. Route-specific body validation stays in the routes.
 *
 * AUTHZ: these endpoints serve the DEVICE-BLIND h3 aggregates (every device
 * folded together), so there is no per-device filtering to do here. Access is
 * gated instead on holding at least one device grant (admins always pass):
 * requireStatsAccess runs in both proxy functions, so no route can skip it.
 */

/**
 * GET proxy: forwards `required` + present `optional` query params to `path`.
 * Pass `signal` (the SvelteKit request signal) to abort the upstream when the
 * client disconnects — matters for expensive endpoints like reachability.
 */
export async function proxyFupostaGet(
	locals: App.Locals,
	path: string,
	url: URL,
	params: { required: string[]; optional?: string[] },
	signal?: AbortSignal
): Promise<Response> {
	await requireStatsAccess(locals);
	const target = new URL(fupostaConfig.baseUrl + path);
	for (const p of params.required) {
		const v = url.searchParams.get(p);
		if (!v) throw error(400, `Missing required parameter: ${p}`);
		target.searchParams.set(p, v);
	}
	for (const p of params.optional ?? []) {
		const v = url.searchParams.get(p);
		if (v) target.searchParams.set(p, v);
	}
	return forward(path, target.toString(), signal ? { signal } : undefined);
}

/** POST proxy: forwards a JSON body to `path`. */
export async function proxyFupostaPost(
	locals: App.Locals,
	path: string,
	body: unknown
): Promise<Response> {
	await requireStatsAccess(locals);
	return forward(path, fupostaConfig.baseUrl + path, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body)
	});
}

async function forward(path: string, url: string, init?: RequestInit): Promise<Response> {
	const reqId = genReqId();
	logger.debug(`fuposta proxy ${path} [${reqId}]`, { url });
	let res: Response;
	try {
		res = await fetch(url, init);
	} catch (e) {
		// Client disconnected (a newer request superseded this one): a cancellation,
		// not a service failure. Rethrow quietly — the response is already moot.
		if (init?.signal?.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
		logger.error(`fuposta proxy ${path} [${reqId}]: unreachable`, {
			error: e instanceof Error ? e.message : String(e)
		});
		throw error(502, 'Bad Gateway: statistics service unavailable');
	}
	// Parsed separately from the fetch: a live upstream answering non-JSON is a
	// different failure than an unreachable one, and must be logged as such.
	let data: unknown;
	try {
		data = await res.json();
	} catch {
		logger.error(`fuposta proxy ${path} [${reqId}]: non-JSON response`, { status: res.status });
		throw error(502, 'Bad Gateway: statistics service returned a malformed response');
	}
	if (!res.ok) {
		logger.warn(`fuposta proxy ${path} [${reqId}]: upstream error ${res.status}`, data as object);
		return json(data, { status: res.status });
	}
	return json(data);
}
