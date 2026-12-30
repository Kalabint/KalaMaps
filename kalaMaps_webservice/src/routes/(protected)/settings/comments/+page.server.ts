import type { RequestEvent } from '@sveltejs/kit';
import { requireComments } from '$lib/server/commentsAccess';
import { listComments } from '$lib/server/storage/comments';

export const load = async (event: RequestEvent) => {
	await requireComments(event.locals);
	return { comments: await listComments() };
};
