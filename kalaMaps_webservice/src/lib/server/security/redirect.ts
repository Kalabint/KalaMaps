/**
 * Open-redirect protection: only relative in-app paths pass.
 */
export function isValidRedirectPath(path: string | null): boolean {
	if (!path) return false;
	if (!path.startsWith('/')) return false;
	if (path.startsWith('//')) return false;
	if (/^\/[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(path)) return false;
	return true;
}
