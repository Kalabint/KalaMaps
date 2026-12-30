/** What the Share sheet asks of POST /api/shares (docs/design/sharing.md). */
export interface ShareRequest {
	serverId: string;
	deviceId: number;
	window:
		| {
				kind: 'live';
				/** From the moment of sharing, or from the start of the running drive. */
				start: 'now' | 'drive';
				/** Epoch ms; null = until ended. */
				until: number | null;
		  }
		| {
				kind: 'drive';
				from: number;
				to: number;
				/** How long the link lasts; null = for ever. */
				keep: 'week' | 'month' | null;
		  };
	shows: {
		name: boolean;
		speed: boolean;
		places: boolean;
		/** One of the asker's places: the way ahead and arrival there, live only. */
		to: number | null;
		/** The device's last known position until a first fix, from "now" only. */
		last: boolean;
	};
	password: string | null;
}

export const KEEP_DAYS = { week: 7, month: 30 } as const;

/** One of the caller's links, as GET /api/shares lists them. */
export interface OwnShare {
	/** The token's hash: names the link without giving it away. */
	id: string;
	serverId: string;
	deviceId: number;
	deviceName: string | null;
	/** Epoch ms. */
	from: number;
	/** null = no end. */
	to: number | null;
	expiresAt: number | null;
	live: boolean;
	over: boolean;
	protected: boolean;
	url: string;
}

/** An existing link's switches, as GET and PATCH /api/shares/{id} answer. */
export interface ShareSettings {
	live: boolean;
	/** Whose link: the caller's, another account's, or no account's (machine API). */
	maker: 'me' | 'other' | 'none';
	name: boolean;
	speed: boolean;
	places: boolean;
	/** The destination's place id, one of the maker's. */
	to: number | null;
	last: boolean;
	/** Epoch ms of the position "last known" shows or would show; null = not to be switched. */
	lastFix: number | null;
	protected: boolean;
}

/** PATCH /api/shares/{id}: only what changes. */
export type ShareChange = Partial<ShareRequest['shows']> & { password?: string | null };
