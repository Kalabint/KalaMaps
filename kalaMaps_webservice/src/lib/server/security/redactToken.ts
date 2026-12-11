/**
 * Share tokens are bearer secrets carried in URL paths. Mask them wherever the app
 * logs a path: /tripshare/<token>[/...] and /api/share-tokens/<token>.
 */
export function redactToken(path: string): string {
	return path.replace(/^(\/tripshare\/|\/api\/share-tokens\/)[^/]+/, '$1<token>');
}
