import { error, json, type RequestEvent } from '@sveltejs/kit';
import { commentId, requireComments } from '$lib/server/commentsAccess';
import { deleteComment, updateComment } from '$lib/server/storage/comments';
import { TEXT_MAX } from '$lib/shared/comments';

export async function PATCH(event: RequestEvent) {
	await requireComments(event.locals);
	const id = commentId(event.params.id);
	const body = await event.request.json().catch(() => null);
	const keys = body && typeof body === 'object' ? Object.keys(body) : [];
	const { state, answer } = body ?? {};
	if (
		!keys.length ||
		!keys.every((k) => k === 'state' || k === 'answer') ||
		(state !== undefined && state !== 'open' && state !== 'done') ||
		(answer !== undefined && (typeof answer !== 'string' || answer.length > TEXT_MAX))
	)
		throw error(400, 'Body must be { "state"?: "open"|"done", "answer"?: string }');
	if (!(await updateComment(id, { state, answer }))) throw error(404, 'No such comment');
	return json({});
}

export async function DELETE(event: RequestEvent) {
	await requireComments(event.locals);
	if (!(await deleteComment(commentId(event.params.id)))) throw error(404, 'No such comment');
	return new Response(null, { status: 204 });
}
