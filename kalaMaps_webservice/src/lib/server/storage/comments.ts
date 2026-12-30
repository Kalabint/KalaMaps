import { kmQuery } from '$lib/server/storage/kalamapsDb';
import type { CommentMeta, CommentRow } from '$lib/shared/comments';

export async function addComment(
	userId: number,
	browser: string,
	meta: CommentMeta,
	shot: { bytes: Buffer; type: string } | null
): Promise<number> {
	const r = await kmQuery<{ id: string }>(
		`INSERT INTO km_comments (user_id, text, strokes, shot, shot_type, shot_w, shot_h,
		   page, app_version, view_w, view_h, dpr, browser, theme, log)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
		[
			userId,
			meta.text,
			JSON.stringify(meta.strokes),
			shot?.bytes ?? null,
			shot?.type ?? null,
			shot ? meta.shot!.w : null,
			shot ? meta.shot!.h : null,
			meta.page,
			meta.version,
			meta.view.w,
			meta.view.h,
			meta.view.dpr,
			browser,
			meta.theme,
			JSON.stringify(meta.log)
		]
	);
	return Number(r.rows[0].id);
}

/** Every comment without its picture: open ones first, newest first. */
export async function listComments(): Promise<CommentRow[]> {
	const r = await kmQuery(
		`SELECT c.id, c.created_at, u.username, c.text, c.strokes, c.page, c.app_version,
		        c.view_w, c.view_h, c.dpr, c.browser, c.theme, c.log, c.shot_w, c.shot_h,
		        c.state, c.answer
		   FROM km_comments c JOIN km_users u ON u.id = c.user_id
		  ORDER BY c.state = 'done', c.id DESC`
	);
	return r.rows.map((row) => ({
		id: Number(row.id),
		at: row.created_at.toISOString(),
		user: row.username,
		text: row.text,
		strokes: row.strokes,
		page: row.page,
		version: row.app_version,
		view: { w: row.view_w, h: row.view_h, dpr: row.dpr },
		browser: row.browser,
		theme: row.theme,
		log: row.log,
		shot: row.shot_w === null ? null : { w: row.shot_w, h: row.shot_h },
		state: row.state,
		answer: row.answer
	}));
}

export async function commentShot(id: number): Promise<{ bytes: Buffer; type: string } | null> {
	const r = await kmQuery<{ shot: Buffer; shot_type: string }>(
		'SELECT shot, shot_type FROM km_comments WHERE id = $1 AND shot IS NOT NULL',
		[id]
	);
	return r.rowCount ? { bytes: r.rows[0].shot, type: r.rows[0].shot_type } : null;
}

/** False where there is no such comment. */
export async function updateComment(
	id: number,
	set: { state?: 'open' | 'done'; answer?: string }
): Promise<boolean> {
	const r = await kmQuery(
		'UPDATE km_comments SET state = COALESCE($2, state), answer = COALESCE($3, answer) WHERE id = $1',
		[id, set.state ?? null, set.answer ?? null]
	);
	return !!r.rowCount;
}

export async function deleteComment(id: number): Promise<boolean> {
	return !!(await kmQuery('DELETE FROM km_comments WHERE id = $1', [id])).rowCount;
}
