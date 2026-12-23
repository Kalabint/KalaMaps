/**
 * The position attributes each engine channel is read from, first one present
 * wins: the Teltonika IO number, then Traccar's own name (Position.java).
 */
export const ENGINE_ATTRS = {
	rpm: ['io36', 'rpm'],
	coolant: ['io32', 'coolantTemp'],
	throttle: ['io41', 'throttle'],
	load: ['io31', 'engineLoad']
} as const;
