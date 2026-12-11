/**
 * Settings nav gater — the SINGLE place that decides which sidebar items a user
 * may see. Pure function of the user's role (+ feature flags); no I/O. The layout
 * SERVER load calls this with `locals.user` (reliable on the server) and ships the
 * result in `data`, so the nav renders correctly on first paint — no gating on
 * reactive client state (`page.data.user`), which is undefined mid-navigation and
 * was making an admin briefly see the non-admin menu (Devices + System only).
 *
 * Live decorations (worker status dots, dead-worker / disabled-user badges) are
 * NOT decided here — the gater only chooses items; the layout fills the badges in.
 */

export interface SettingsNavItem {
	href: string;
	label: string;
	/** material-icons ligature; omitted for service items (they render a status dot). */
	icon?: string;
	/** Service items: the worker name whose live status dot to show. */
	worker?: string;
	/** A dynamic count badge the layout attaches (decoration only). */
	badge?: 'disabledUsers' | 'deadWorkers';
}

export interface SettingsNavGroup {
	label?: string;
	/** material-icons ligature for the group label. */
	icon?: string;
	items: SettingsNavItem[];
}

export interface SettingsNavInput {
	isAdmin: boolean;
}

const SERVICES = ['loader', 'pruner', 'fuposta'] as const;

export function buildSettingsNav({ isAdmin }: SettingsNavInput): SettingsNavGroup[] {
	// System is status-only and visible to everyone (its editor is admin-gated on the page);
	// Devices and Preferences (the viewer's own UI settings) are everyone's.
	// Users / Connections / Services are admin-only. Connections sits with the pages a
	// new admin needs first: nothing else has content before a Traccar is connected.
	const main: SettingsNavItem[] = [
		{ href: '/settings/system', label: 'System', icon: 'dvr', badge: 'deadWorkers' },
		{ href: '/settings/devices', label: 'Devices', icon: 'dns' },
		...(isAdmin ? [{ href: '/settings/connections', label: 'Connections', icon: 'hub' }] : []),
		{ href: '/settings/preferences', label: 'Preferences', icon: 'tune' }
	];
	if (isAdmin) {
		main.push({ href: '/settings/users', label: 'Users', icon: 'group', badge: 'disabledUsers' });
		main.push({ href: '/settings/shares', label: 'Share links', icon: 'share' });
	}

	const groups: SettingsNavGroup[] = [{ items: main }];
	if (!isAdmin) return groups;

	groups.push({
		label: 'Services',
		icon: 'storage',
		items: SERVICES.map((svc) => ({
			href: `/settings/services/${svc}`,
			label: svc.charAt(0).toUpperCase() + svc.slice(1),
			worker: svc
		}))
	});
	return groups;
}
