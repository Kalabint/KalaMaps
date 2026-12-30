import { describe, it, expect, vi, beforeEach } from 'vitest';

// The guard and the checks of /api/comments; the database is stubbed.
vi.mock('$lib/server/settings', () => ({ getEffectiveSetting: vi.fn() }));
vi.mock('$lib/server/storage/comments', () => ({
	addComment: vi.fn().mockResolvedValue(5),
	listComments: vi.fn().mockResolvedValue([]),
	commentShot: vi.fn().mockResolvedValue(null),
	updateComment: vi.fn().mockResolvedValue(true),
	deleteComment: vi.fn().mockResolvedValue(true)
}));
vi.mock('$lib/server/security/permissions', () => ({
	requireAdmin: (locals: { user: { isAdmin: boolean } }) => {
		if (!locals.user.isAdmin) throw Object.assign(new Error(), { status: 403 });
		return locals.user;
	}
}));
vi.mock('$lib/server/devices', () => ({ serverNames: vi.fn().mockResolvedValue({}) }));
vi.mock('../../../src/routes/(protected)/layout-helpers', () => ({
	fetchAuthorizedDevices: vi.fn().mockResolvedValue([])
}));

import { GET, POST } from '../../../src/routes/(protected)/api/comments/+server';
import { PATCH, DELETE } from '../../../src/routes/(protected)/api/comments/[id]/+server';
import { GET as SHOT } from '../../../src/routes/(protected)/api/comments/[id]/shot/+server';
import { load } from '../../../src/routes/(protected)/+layout.server';
import { getEffectiveSetting } from '$lib/server/settings';
import { addComment, updateComment } from '$lib/server/storage/comments';

const setting = vi.mocked(getEffectiveSetting);
const addMock = vi.mocked(addComment);
const updateMock = vi.mocked(updateComment);

const META = {
	text: 'here',
	strokes: [],
	page: '/map',
	version: 'dev',
	view: { w: 360, h: 646, dpr: 3 },
	theme: 'dark',
	log: [],
	shot: { w: 540, h: 969 }
};
/** An uploaded file as the server reads it (jsdom's own Blob has no arrayBuffer). */
const file = (s: string, size = s.length) => ({
	size,
	arrayBuffer: async () => new TextEncoder().encode(s).buffer
});
const WEBP = file('RIFF0000WEBPVP8 ');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function event({ admin = true, meta = META as unknown, shot = WEBP as ReturnType<typeof file> | null, body = {} }): any {
	const form = new Map<string, unknown>([['meta', JSON.stringify(meta)]]);
	if (shot) form.set('shot', shot);
	return {
		locals: { user: { id: 3, isAdmin: admin, prefs: {} } },
		params: { id: '5' },
		url: new URL('http://km.example/map'),
		depends: () => {},
		request: {
			headers: new Headers({ 'user-agent': 'Test' }),
			formData: async () => form,
			json: async () => body
		}
	};
}

async function status(p: Promise<unknown>): Promise<number> {
	try {
		return ((await p) as Response).status;
	} catch (e) {
		return (e as { status: number }).status;
	}
}

beforeEach(() => {
	vi.clearAllMocks();
	setting.mockImplementation(async (key) => (key === 'webservice.comments_enabled' ? true : 10));
});

describe('the setting off', () => {
	beforeEach(() => setting.mockResolvedValue(false));

	it('answers 404 on every endpoint, to an administrator too', async () => {
		for (const call of [GET, POST, PATCH, DELETE, SHOT])
			expect(await status(call(event({})))).toBe(404);
	});

	it('gives the pages nothing to load', async () => {
		expect(await load(event({}))).toMatchObject({ comments: null });
	});
});

describe('the setting on', () => {
	it('is for administrators only', async () => {
		for (const call of [GET, POST, PATCH, DELETE, SHOT])
			expect(await status(call(event({ admin: false })))).toBe(403);
		expect(await load(event({ admin: false }))).toMatchObject({ comments: null });
		expect(await load(event({}))).toMatchObject({ comments: { version: expect.any(String) } });
	});

	it('keeps a comment with its picture', async () => {
		expect(await status(POST(event({})))).toBe(201);
		const [user, browser, meta, shot] = addMock.mock.calls[0];
		expect([user, browser, meta.text, shot?.type]).toEqual([3, 'Test', 'here', 'image/webp']);
	});

	it('refuses a body that is no comment or no picture', async () => {
		for (const bad of [
			{ meta: { ...META, text: '' } },
			{ shot: null },
			{ meta: { ...META, shot: null } },
			{ shot: file('<svg/>') },
			{ shot: file('RIFF0000WEBP', 440_001) }
		])
			expect(await status(POST(event(bad)))).toBe(400);
		expect(addMock).not.toHaveBeenCalled();
	});

	it('sets state and answer, and nothing else', async () => {
		expect(await status(PATCH(event({ body: { state: 'done', answer: 'fixed' } })))).toBe(200);
		expect(updateMock).toHaveBeenCalledWith(5, { state: 'done', answer: 'fixed' });
		for (const body of [{}, { state: 'closed' }, { answer: 1 }, { text: 'x' }])
			expect(await status(PATCH(event({ body })))).toBe(400);
		updateMock.mockResolvedValueOnce(false);
		expect(await status(PATCH(event({ body: { state: 'open' } })))).toBe(404);
	});
});
