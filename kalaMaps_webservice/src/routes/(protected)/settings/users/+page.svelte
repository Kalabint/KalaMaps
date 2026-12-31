<!--
  Settings > Users: one line per account, leading to the user's page, where everything
  about them is set.
-->
<script lang="ts">
	import { fullDate } from '$lib/utils/dateLabels';
	import DeviceFrame from '../devices/DeviceFrame.svelte';
	import DeviceName from '../devices/DeviceName.svelte';
	import type { PageData } from './$types';

	export let data: PageData;

	type User = PageData['users'][number];

	let query = '';
	$: q = query.trim().toLowerCase();
	$: shown = q
		? data.users.filter((u) => `${u.username} ${u.name} ${u.email}`.toLowerCase().includes(q))
		: data.users;

	const WORDS = { search: 'Search users', all: '', tick: '', untick: '' };

	const isExpired = (u: User) =>
		u.expiresAt !== null && new Date(u.expiresAt).getTime() < Date.now();

	function deviceCount(u: User): string {
		if (u.isAdmin) return 'all devices';
		const n = u.deviceKeys.length;
		return n === 0 ? 'no devices' : n === 1 ? '1 device' : `${n} devices`;
	}
</script>

<svelte:head>
	<title>KalaMaps - Users</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>Users</h3>
		<a class="btn btn-accent add" href="/settings/users/new">
			<span class="material-icons">add</span>New user
		</a>
	</div>
	<p class="ch-sub">
		Tap a user to open their settings.
		{#if data.userSync}
			{#each data.userSync.failures as f (f.serverId)}
				<span class="failed">
					{f.users === null
						? 'Traccar users'
						: `${f.users} Traccar user${f.users === 1 ? '' : 's'}`} of “{f.name}” not added: {f.reason}
				</span>
			{:else}
				New Traccar users are added every {data.userSync.minutes === 1
					? 'minute'
					: `${data.userSync.minutes} minutes`}{data.userSync.autoEnable
					? '.'
					: ', disabled until you enable them.'}
			{/each}
		{/if}
	</p>

	<DeviceFrame bind:query search={data.users.length > 0} words={WORDS} demo={false}>
		<table class="dtable">
			<tbody>
				{#each shown as u (u.id)}
					<tr class="dev-line" class:put-away={u.disabled}>
						<td>
							<div class="line">
								<a class="lead" href={`/settings/users/${u.id}`}>
									<span class="material-icons icon" aria-hidden="true"
										>{u.isAdmin ? 'admin_panel_settings' : 'person'}</span
									>
									<DeviceName name={u.name || u.username}>
										{#if u.name && u.name !== u.username}<span>{u.username}</span>{/if}
										{#if u.isAdmin}<span>Administrator</span>{/if}
										{#if u.disabled}<span>Disabled</span>{/if}
										{#if isExpired(u)}
											<span class="expired">Expired</span>
										{:else if u.expiresAt}
											<span>Expires {fullDate(u.expiresAt.slice(0, 10))}</span>
										{/if}
										<span>{deviceCount(u)}</span>
										{#if u.source}<span>{u.source}</span>{/if}
									</DeviceName>
								</a>
								<span class="material-icons chevron" aria-hidden="true">chevron_right</span>
							</div>
						</td>
					</tr>
				{/each}
				{#if shown.length === 0}
					<tr>
						<td class="none">
							{data.users.length === 0 ? 'No users yet.' : `No user matches “${query.trim()}”.`}
						</td>
					</tr>
				{/if}
			</tbody>
		</table>
	</DeviceFrame>
</div>

<style>
	.add {
		margin-left: auto;
		text-decoration: none;
	}
	/* a long name ends in an ellipsis instead of widening the table */
	.dtable {
		table-layout: fixed;
	}
	.dev-line :global(.dev-name),
	.dev-line :global(.dev-meta > span) {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.expired {
		color: var(--km-danger);
	}
	.failed {
		display: block;
		color: var(--km-danger);
		overflow-wrap: anywhere;
	}
</style>
