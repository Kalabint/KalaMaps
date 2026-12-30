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
	/** The viewer's own page: the account popup lists it too. */
	own?: boolean;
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

/** What the user reads for each service; the key stays the internal name (URLs, workers, jobs). */
export const SERVICE_LABELS: Record<(typeof SERVICES)[number], string> = {
	loader: 'Loader',
	pruner: 'Pruner',
	fuposta: 'H3 ingestor'
};

/** A service's display label; an unknown key shows as given. */
export function serviceLabel(svc: string): string {
	return (SERVICE_LABELS as Record<string, string>)[svc] ?? svc;
}

/** A worker's display name: the fuposta workers (fuposta, fuposta-ingestor) read as the H3 ingestor. */
export function workerLabel(name: string): string {
	return name === 'fuposta' || name.startsWith('fuposta-') ? SERVICE_LABELS.fuposta : name;
}

export function buildSettingsNav({ isAdmin }: SettingsNavInput): SettingsNavGroup[] {
	// System is status-only and visible to everyone (its editor is admin-gated on the page);
	// Devices, Stored data, Preferences and Access keys (the viewer's own) are everyone's.
	// Users / Connections / Services are admin-only. Connections sits with the pages a
	// new admin needs first: nothing else has content before a Traccar is connected.
	const main: SettingsNavItem[] = [
		{ href: '/settings/system', label: 'System', icon: 'dvr', badge: 'deadWorkers' },
		{ href: '/settings/devices', label: 'Devices', icon: 'dns' },
		...(isAdmin ? [{ href: '/settings/connections', label: 'Connections', icon: 'hub' }] : []),
		{ href: '/settings/preferences', label: 'Preferences', icon: 'tune', own: true },
		{ href: '/settings/access-keys', label: 'Access keys', icon: 'vpn_key', own: true }
	];
	if (isAdmin) {
		main.push({ href: '/settings/users', label: 'Users', icon: 'group', badge: 'disabledUsers' });
	}
	const shares = isAdmin ? '/settings/shares' : '/settings/shares/mine';
	main.push({ href: shares, label: 'Share links', icon: 'share', own: true });
	// What is stored of the devices: among the services for admins, else last.
	const data = { href: '/settings/data', label: 'Stored data', icon: 'inventory_2' };

	const groups: SettingsNavGroup[] = [{ items: main }];
	if (!isAdmin) {
		main.push(data);
		return groups;
	}

	groups.push({
		label: 'Services',
		icon: 'storage',
		items: [
			data,
			...SERVICES.map((svc) => ({
				href: `/settings/services/${svc}`,
				label: SERVICE_LABELS[svc],
				worker: svc
			}))
		]
	});
	return groups;
}

/** The viewer's own pages, as the account popup lists them. */
export function ownPages(input: SettingsNavInput): SettingsNavItem[] {
	return buildSettingsNav(input)[0].items.filter((i) => i.own);
}
