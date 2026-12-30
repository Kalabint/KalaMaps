import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireComments } from '$lib/server/commentsAccess';
import { addComment, listComments } from '$lib/server/storage/comments';
import { checkComment, imageType, SHOT_MAX_BYTES } from '$lib/shared/comments';

export async function GET(event: RequestEvent) {
	await requireComments(event.locals);
	return json(await listComments());
}

export async function POST(event: RequestEvent) {
	const user = await requireComments(event.locals);
	const form = await event.request.formData().catch(() => null);
	const text = form?.get('meta');
	const meta = typeof text === 'string' ? checkComment(text) : undefined;
	if (!meta) throw error(400, 'Not a comment');

	const file = form!.get('shot');
	let shot = null;
	if (file !== null || meta.shot) {
		if (typeof file === 'string' || !file || !meta.shot || file.size > SHOT_MAX_BYTES)
			throw error(400, 'Not a picture');
		const bytes = Buffer.from(await file.arrayBuffer());
		const type = imageType(bytes);
		if (!type) throw error(400, 'Not a picture');
		shot = { bytes, type };
	}
	const browser = (event.request.headers.get('user-agent') ?? '').slice(0, 400);
	return json({ id: await addComment(user.id, browser, meta, shot) }, { status: 201 });
}
