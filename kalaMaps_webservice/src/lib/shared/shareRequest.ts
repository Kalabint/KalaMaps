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
