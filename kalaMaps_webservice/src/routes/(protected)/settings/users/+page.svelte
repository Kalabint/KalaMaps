<script lang="ts">
	import type { ActionData, PageData } from './$types';
	import { enhance } from '$app/forms';

	export let data: PageData;
	export let form: ActionData;

	let expandedId: number | null = null;

	function toggle(id: number) {
		expandedId = expandedId === id ? null : id;
	}

	function providerLabel(user: PageData['users'][number]): string {
		return user.oidcSub ? 'OIDC' : 'local';
	}

	function isExpired(user: PageData['users'][number]): boolean {
		return user.expiresAt !== null && new Date(user.expiresAt).getTime() < Date.now();
	}
</script>

<svelte:head>
	<title>KalaMaps - Users</title>
</svelte:head>

<div class="users-page">
	<h1>Users</h1>

	<section class="create-section">
		<h2>New user</h2>
		<form method="POST" action="?/create" use:enhance>
			<div class="field-row">
				<input name="username" type="text" placeholder="Username" autocomplete="off" required />
				<input name="name" type="text" placeholder="Display name" autocomplete="off" />
				<input name="email" type="text" placeholder="Login name" autocomplete="off" />
				<input
					name="password"
					type="password"
					placeholder="Password (min 8 chars)"
					autocomplete="new-password"
					required
				/>
				<label class="checkbox-label"><input name="isAdmin" type="checkbox" /> Admin</label>
				<button type="submit">Create</button>
			</div>
			{#if form && 'createError' in form && form.createError}
				<p class="form-error">{form.createError}</p>
			{/if}
		</form>
	</section>

	<section>
		<h2>Accounts</h2>
		{#if form && 'updateError' in form && form.updateError}
			<p class="form-error">{form.updateError}</p>
		{/if}
		{#if form && 'deleteError' in form && form.deleteError}
			<p class="form-error">{form.deleteError}</p>
		{/if}
		<table>
			<thead>
				<tr>
					<th>Username</th>
					<th>Name</th>
					<th>Login name</th>
					<th>Provider</th>
					<th>Admin</th>
					<th>Status</th>
					<th>Devices</th>
					<th></th>
				</tr>
			</thead>
			<tbody>
				{#each data.users as user (user.id)}
					<tr class:disabled-row={user.disabled}>
						<td>{user.username}</td>
						<td>{user.name}</td>
						<td>{user.email}</td>
						<td>{providerLabel(user)}</td>
						<td>{user.isAdmin ? 'yes' : ''}</td>
						<td>
							<form method="POST" action="?/setDisabled" use:enhance>
								<input type="hidden" name="id" value={user.id} />
								<label class="checkbox-label" title="Tick to disable this account">
									<input
										type="checkbox"
										name="disabled"
										checked={user.disabled}
										on:change={(e) => e.currentTarget.form?.requestSubmit()}
									/>
									{user.disabled ? 'disabled' : isExpired(user) ? 'expired' : 'active'}
								</label>
							</form>
						</td>
						<td>{user.isAdmin ? 'all' : user.deviceIds.length}</td>
						<td>
							<button type="button" class="link-button" on:click={() => toggle(user.id)}>
								{expandedId === user.id ? 'Close' : 'Edit'}
							</button>
						</td>
					</tr>
					{#if expandedId === user.id}
						<tr class="edit-row">
							<td colspan="8">
								<form method="POST" action="?/update" use:enhance>
									<input type="hidden" name="id" value={user.id} />
									<div class="edit-grid">
										<label>
											Display name
											<input name="name" type="text" value={user.name} />
										</label>
										<label>
											Login name
											<input name="email" type="text" value={user.email} />
										</label>
										<label>
											New password {user.hasPassword ? '(set)' : '(none — OIDC only)'}
											<input
												name="password"
												type="password"
												placeholder="Leave empty to keep"
												autocomplete="new-password"
											/>
										</label>
										<label>
											Expires (empty = never)
											<input
												name="expiresAt"
												type="date"
												value={user.expiresAt ? user.expiresAt.slice(0, 10) : ''}
											/>
										</label>
										<div class="flags">
											<label class="checkbox-label">
												<input name="isAdmin" type="checkbox" checked={user.isAdmin} /> Admin
											</label>
											<label class="checkbox-label">
												<input name="disabled" type="checkbox" checked={user.disabled} /> Disabled
											</label>
										</div>
									</div>
									<fieldset class="devices-fieldset">
										<legend>
											Device access {user.isAdmin ? '(admins see all devices regardless)' : ''}
										</legend>
										{#if data.devices.length === 0}
											<p class="hint">No devices known yet — they are imported on OIDC login.</p>
										{:else}
											<div class="device-list">
												{#each data.devices as device (device.id)}
													<label class="checkbox-label">
														<input
															name="deviceIds"
															type="checkbox"
															value={device.id}
															checked={user.deviceIds.includes(device.id)}
														/>
														{device.name} (#{device.id})
													</label>
												{/each}
											</div>
										{/if}
									</fieldset>
									<div class="edit-actions">
										<button type="submit">Save</button>
									</div>
								</form>
								<form
									method="POST"
									action="?/delete"
									use:enhance
									on:submit={(e) => {
										if (!confirm(`Delete user "${user.username}"? This cannot be undone.`)) {
											e.preventDefault();
										}
									}}
								>
									<input type="hidden" name="id" value={user.id} />
									<button type="submit" class="danger">Delete user</button>
								</form>
							</td>
						</tr>
					{/if}
				{/each}
			</tbody>
		</table>
	</section>
</div>

<style>
	.users-page {
		max-width: 960px;
	}

	h1 {
		font-size: 1.5rem;
		margin: 0 0 1.5rem;
	}

	h2 {
		font-size: 1.125rem;
		margin: 0 0 0.75rem;
	}

	.create-section {
		margin-bottom: 2rem;
		padding: 1rem;
		background: white;
		color: #1f2937;
		border: 1px solid #e0e0e0;
		border-radius: 0.375rem;
	}

	.field-row {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
	}

	.field-row input[type='text'],
	.field-row input[type='password'] {
		padding: 0.5rem;
		border: 1px solid #ddd;
		border-radius: 0.25rem;
		font-size: 0.875rem;
		color: #1f2937;
		background: #fff;
	}

	.checkbox-label {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		font-size: 0.875rem;
		white-space: nowrap;
	}

	button {
		padding: 0.5rem 1rem;
		background: #2196f3;
		color: white;
		border: none;
		border-radius: 0.25rem;
		font-size: 0.875rem;
		cursor: pointer;
	}

	button:hover {
		background: #1e88e5;
	}

	button.danger {
		background: #e53935;
	}

	button.danger:hover {
		background: #d32f2f;
	}

	.link-button {
		background: none;
		color: #2196f3;
		padding: 0;
	}

	.link-button:hover {
		background: none;
		text-decoration: underline;
	}

	table {
		width: 100%;
		border-collapse: collapse;
		background: white;
		color: #1f2937;
		border: 1px solid #e0e0e0;
		border-radius: 0.375rem;
	}

	th,
	td {
		text-align: left;
		padding: 0.625rem 0.75rem;
		font-size: 0.875rem;
		border-bottom: 1px solid #eee;
	}

	th {
		color: #666;
		font-weight: 500;
	}

	.disabled-row td {
		color: #aaa;
	}

	.edit-row td {
		background: #fafafa;
	}

	.edit-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
		gap: 0.75rem;
		margin-bottom: 0.75rem;
	}

	.edit-grid label {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: 0.8125rem;
		color: #666;
	}

	.edit-grid input {
		padding: 0.5rem;
		border: 1px solid #ddd;
		border-radius: 0.25rem;
		font-size: 0.875rem;
		color: #1f2937;
		background: #fff;
	}

	.flags {
		display: flex;
		align-items: end;
		gap: 1rem;
	}

	.devices-fieldset {
		border: 1px solid #e0e0e0;
		border-radius: 0.25rem;
		padding: 0.75rem;
		margin-bottom: 0.75rem;
	}

	.devices-fieldset legend {
		font-size: 0.8125rem;
		color: #666;
		padding: 0 0.375rem;
	}

	.device-list {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
		gap: 0.375rem;
	}

	.edit-actions {
		margin-bottom: 0.75rem;
	}

	.hint {
		font-size: 0.8125rem;
		color: #888;
		margin: 0;
	}

	.form-error {
		color: #e53935;
		font-size: 0.875rem;
		margin: 0.5rem 0 0;
	}
</style>
