/**
 * Share tokens and access keys are bearer secrets. Mask them wherever the app logs a
 * path: /tripshare/<token>[/...], /api/share-tokens/<token>, and an access key put
 * anywhere in a path (it belongs in the Authorization header only).
 */
export function redactToken(path: string): string {
	return path
		.replace(/^(\/tripshare\/|\/api\/share-tokens\/)[^/]+/, '$1<token>')
		.replace(/kmk_[\w-]+/g, 'kmk_<key>');
}
