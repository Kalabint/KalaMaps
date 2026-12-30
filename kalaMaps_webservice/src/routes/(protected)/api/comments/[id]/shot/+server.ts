import { error, type RequestEvent } from '@sveltejs/kit';
import { commentId, requireComments } from '$lib/server/commentsAccess';
import { commentShot } from '$lib/server/storage/comments';

export async function GET(event: RequestEvent) {
	await requireComments(event.locals);
	const shot = await commentShot(commentId(event.params.id));
	if (!shot) throw error(404, 'No picture');
	return new Response(new Uint8Array(shot.bytes), {
		headers: {
			'content-type': shot.type,
			'cache-control': 'private, max-age=3600',
			'x-content-type-options': 'nosniff'
		}
	});
}
