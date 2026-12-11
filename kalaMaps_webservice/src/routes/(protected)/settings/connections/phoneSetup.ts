/** What a phone needs to push to the public OsmAnd receiver (/api/osmand). */
export function phoneSetup(origin: string) {
	const url = `${origin}/api/osmand`;
	return {
		url,
		// Traccar's documented OsmAnd template; the id is whatever unique id the phone sends.
		osmand: `${url}?id=<device id>&lat={0}&lon={1}&timestamp={2}&hdop={3}&altitude={4}&speed={5}`
	};
}
