/**
 * Open-redirect protection: only relative in-app paths pass.
 */
export function isValidRedirectPath(path: string | null): boolean {
	if (!path) return false;
	if (!path.startsWith('/')) return false;
	if (path.startsWith('//')) return false;
	// Backslash is treated as '/' in a special-scheme authority by the WHATWG URL
	// spec, so '/\evil.com' resolves to '//evil.com' -> http://evil.com. Reject any
	// backslash outright (also covers '/\/', '/\\', etc.).
	if (path.includes('\\')) return false;
	if (/^\/[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(path)) return false;
	return true;
}
