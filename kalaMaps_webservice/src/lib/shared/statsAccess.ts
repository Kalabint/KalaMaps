/**
 * Whether the fleet-wide statistics tools are usable by this account: the server
 * answers 403 to them unless the account is an administrator or holds at least one
 * device grant (permissions.ts requireStatsAccess). The UI hides them under the same
 * rule so a grant-less account is not shown tools that only fail. `authorizedDevices`
 * is the layout's device list, which is the same allow-minus-block set.
 */
export function hasStatsAccess(
	user: { isAdmin?: boolean } | null | undefined,
	authorizedDevices: readonly unknown[] | null | undefined
): boolean {
	if (!user) return true; // no session data on this page (share view): nothing to hide
	return user.isAdmin === true || (authorizedDevices?.length ?? 0) > 0;
}
