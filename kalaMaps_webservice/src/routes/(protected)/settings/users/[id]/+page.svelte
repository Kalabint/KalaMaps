<!--
  Everything about one user, arranged as the page of a device: folding parts, Cancel and
  Save. Nothing is stored before Save.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { afterNavigate, goto, invalidateAll } from '$app/navigation';
	import type { SubmitFunction } from '@sveltejs/kit';
	import DeviceMultiSelect from '$lib/components/DeviceMultiSelect.svelte';
	import KmDateInput from '$lib/components/KmDateInput.svelte';
	import { DATE_CEILING, dateFromDayText } from '$lib/utils/dateField';
	import { confirmSubmit, lostSubmit } from '$lib/utils/forms';
	import { deviceRefKey } from '$lib/deviceRef';
	import FormColumn from '../../form/FormColumn.svelte';
	import FormPart from '../../form/FormPart.svelte';
	import FormField from '../../form/FormField.svelte';
	import TickRow from '../../form/TickRow.svelte';

	let { data } = $props();

	let user = $derived(data.account);
	let title = $derived(user ? user.name || user.username : 'New user');

	// The server is named only where a number or a name alone does not say which device.
	const twice = <T,>(all: T[], one: T) => all.indexOf(one) !== all.lastIndexOf(one);
	let choices = $derived.by(() => {
		const numbers = data.devices.map((d) => d.id);
		const names = data.devices.map((d) => d.name);
		return data.devices.map((d) => ({
			id: deviceRefKey({ serverId: d.serverId, deviceId: d.id }),
			number: d.id,
			name: d.name,
			disabled: d.disabled,
			server:
				twice(numbers, d.id) || twice(names, d.name)
					? data.serverNames[d.serverId] || d.serverId
					: undefined
		}));
	});

	// ── The form: what is typed and ticked, and the devices as the page opened ──
	function read() {
		const u = data.account;
		return {
			name: u?.name ?? '',
			username: u?.username ?? '',
			password: '',
			isAdmin: u?.isAdmin ?? false,
			active: !u?.disabled,
			passwordChange: !u?.readonly,
			expires: dateFromDayText(u?.expiresAt),
			email: u?.email ?? '',
			deviceKeys: [...(u?.deviceKeys ?? [])] as string[]
		};
	}
	// Read once per user: a reload of the page's data leaves what is typed.
	let filled = untrack(() => data.account?.id);
	let start = $state.raw(untrack(read));
	let draft = $state(untrack(read));
	$effect.pre(() => {
		if (data.account?.id === filled) return;
		filled = data.account?.id;
		untrack(() => {
			start = read();
			draft = read();
			errorMsg = '';
		});
	});

	const set = (keys: string[]) => [...keys].sort().join();
	let devicesChanged = $derived(!draft.isAdmin && set(draft.deviceKeys) !== set(start.deviceKeys));

	let passwordState = $derived(
		!user
			? 'At least 8 characters.'
			: user.hasPassword
				? 'A password is set. Leave empty to keep it.'
				: data.signIn
					? `None, signs in through ${data.source}.`
					: 'None, so this user cannot sign in yet.'
	);

	// ── Save, Cancel and Delete ──
	let errorMsg = $state('');
	let busy = $state(false);

	const save: SubmitFunction = () => {
		busy = true;
		errorMsg = '';
		return async ({ result, update }) => {
			if (lostSubmit(result)) {
				busy = false;
				return;
			}
			if (result.type === 'failure') {
				errorMsg = String(result.data?.error ?? 'Change refused');
				const made = result.data?.createdId as number | undefined;
				if (made === undefined) await invalidateAll();
				else {
					// Created, not all of it stored: on as that user, with what is typed.
					filled = made;
					draft.password = '';
					await goto(`/settings/users/${made}`, { replaceState: true, invalidateAll: true });
					start = read();
				}
				busy = false;
				return;
			}
			await update({ reset: false });
			busy = false;
			if (result.type === 'success') leave();
		};
	};

	const removed: SubmitFunction = () => {
		return async ({ result, update }) => {
			if (lostSubmit(result)) return;
			if (result.type === 'success')
				await goto('/settings/users', { replaceState: true, invalidateAll: true });
			else if (result.type === 'failure') errorMsg = String(result.data?.error ?? 'Change refused');
			else await update();
		};
	};

	let cameFromApp = false;
	afterNavigate(({ from }) => {
		cameFromApp = !!from?.url;
	});
	function leave(): void {
		if (cameFromApp) history.back();
		else void goto('/settings/users');
	}
</script>

<svelte:head>
	<title>KalaMaps - {title}</title>
</svelte:head>

<div class="settings-content">
	<FormColumn>
		<form method="POST" action="?/save" use:enhance={save}>
			{#key user?.id}
				<div class="parts">
					<FormPart title="Required" open>
						<FormField label="Name" name="name" bind:value={draft.name} />
						<FormField
							label="User name"
							name="username"
							disabled={!!user}
							bind:value={draft.username}
						/>
						<FormField
							label={user ? 'New password' : 'Password'}
							name="password"
							type="password"
							help={passwordState}
							bind:value={draft.password}
						/>
					</FormPart>
					<FormPart title="Access" open>
						<TickRow
							label="Administrator"
							name="isAdmin"
							disabled={data.own}
							bind:checked={draft.isAdmin}
						/>
						<TickRow label="Active" name="active" disabled={data.own} bind:checked={draft.active} />
						{#if data.own}
							<!-- a disabled box posts nothing -->
							<input type="hidden" name="isAdmin" value="on" />
							<input type="hidden" name="active" value="on" />
						{/if}
						<TickRow
							label="May change the password"
							name="passwordChange"
							bind:checked={draft.passwordChange}
						/>
						<div class="expires">
							<label for="user-expires">Expires (empty = never)</label>
							<KmDateInput
								dateOnly
								id="user-expires"
								name="expiresAt"
								max={DATE_CEILING}
								bind:value={draft.expires}
							/>
						</div>
						<FormField label="Traccar login" name="email" bind:value={draft.email} />
					</FormPart>
					<FormPart title="Devices" open>
						{#if draft.isAdmin}
							<p class="hint">An administrator sees all devices.</p>
						{:else if data.devices.length === 0}
							<p class="hint">
								No devices yet. They arrive with the first Sync under
								<a href="/settings/connections">Connections</a>.
							</p>
						{:else}
							<div class="picker">
								<DeviceMultiSelect
									devices={choices}
									selected={draft.deviceKeys}
									on:change={(e) => (draft.deviceKeys = e.detail)}
								/>
							</div>
							{#if devicesChanged}<input type="hidden" name="devices" value="on" />{/if}
						{/if}
					</FormPart>
				</div>
			{/key}

			{#if errorMsg}
				<div class="notice warn" role="alert">
					<span class="material-icons">error_outline</span><span>{errorMsg}</span>
				</div>
			{/if}
			<div class="buttons">
				<button type="button" class="btn btn-ghost" onclick={leave}>Cancel</button>
				<button type="submit" class="btn btn-accent" disabled={busy}>Save</button>
			</div>
		</form>

		{#if user && !data.own}
			<form
				class="delete"
				method="POST"
				action="?/delete"
				use:enhance={confirmSubmit(
					{
						title: `Delete user “${user.username}”?`,
						body:
							data.source === 'Traccar'
								? 'This cannot be undone. The account in Traccar stays. It is not added here again by itself.'
								: 'This cannot be undone.',
						confirm: 'Delete',
						danger: true
					},
					removed
				)}
			>
				<button type="submit" class="btn btn-danger-ghost">Delete user</button>
			</form>
		{/if}
	</FormColumn>
</div>

<style>
	.delete {
		display: flex;
		justify-content: center;
		margin-top: 32px;
	}
	.delete .btn {
		min-height: 44px;
	}
	.expires {
		--km-date-padding: 11px 12px;
		--km-date-font: 16px;
		--km-date-background: var(--km-surface);
	}
	.expires label {
		display: block;
		margin: 0 0 4px;
		font-size: 12px;
		color: var(--km-text-muted);
	}
	.hint {
		margin: 0;
		font-size: 13px;
		color: var(--km-text-muted);
	}
	/* a long device name wraps instead of widening the page */
	.picker :global(.chip) {
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.picker :global(.panel) {
		max-width: min(26rem, calc(100vw - 56px));
	}
</style>
