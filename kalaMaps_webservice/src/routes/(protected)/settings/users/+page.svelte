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

<div class="settings-content users-page">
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
		<div class="tscroll km-scroll">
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
									<label class="checkbox-label" title="Untick to disable this account">
										<input
											type="checkbox"
											name="active"
											checked={!user.disabled}
											on:change={(e) => e.currentTarget.form?.requestSubmit()}
										/>
										<span class="statustext"
											>{user.disabled ? 'disabled' : isExpired(user) ? 'expired' : 'active'}</span
										>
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
									<div class="edit-wrap">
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
														<input name="active" type="checkbox" checked={!user.disabled} /> Active
													</label>
												</div>
											</div>
											<fieldset class="devices-fieldset">
												<legend>
													Device access {user.isAdmin ? '(admins see all devices regardless)' : ''}
												</legend>
												{#if data.devices.length === 0}
													<p class="hint">
														No devices known yet — they are imported on OIDC login.
													</p>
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
									</div>
								</td>
							</tr>
						{/if}
					{/each}
				</tbody>
			</table>
		</div>
	</section>
</div>

<style>
	/* Dark theme: the whole app shell is dark (body #eee on a dark page). This page
	   uses the same --km-* tokens the rest of /settings does (defined in settings.css
	   on .settings-layout). No separate light mode exists — these are the only styles. */
	/* Width, centring and edge padding come from .settings-content (settings.css),
	   same as every other settings page — this class only carries what is local. */
	.users-page {
		color: var(--km-text);
	}

	h1 {
		font-size: 1.5rem;
		margin: 0 0 1.5rem;
		color: var(--km-text-strong);
	}

	h2 {
		font-size: 1.125rem;
		margin: 0 0 0.75rem;
		color: var(--km-text-strong);
	}

	.create-section {
		margin-bottom: 2rem;
		padding: 1rem;
		background: var(--km-surface);
		color: var(--km-text);
		border: 1px solid var(--km-border);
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
		border: 1px solid var(--km-border);
		border-radius: 0.25rem;
		font-size: 0.875rem;
		color: var(--km-text-strong);
		background: var(--km-surface-sunk);
	}

	.field-row input::placeholder,
	.edit-grid input::placeholder {
		color: var(--km-text-dim);
	}

	.field-row input:focus,
	.edit-grid input:focus {
		border-color: var(--km-accent);
		outline: none;
	}

	.checkbox-label {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		font-size: 0.875rem;
		white-space: nowrap;
	}

	/* The word swaps between active / disabled / expired as you toggle. The table is
	   auto-layout, so a longer word re-widths the whole column and the row jumps under
	   the cursor. Reserve the width of the longest label so nothing moves. */
	.statustext {
		display: inline-block;
		min-width: 4.5rem;
	}

	button {
		padding: 0.5rem 1rem;
		background: var(--km-accent);
		color: #fff;
		border: 1px solid transparent;
		border-radius: 0.25rem;
		font-size: 0.875rem;
		cursor: pointer;
	}

	button:hover {
		background: #2f6dc4;
	}

	button.danger {
		background: transparent;
		color: #e08a8a;
		border-color: rgba(255, 107, 107, 0.4);
	}

	button.danger:hover {
		background: rgba(255, 107, 107, 0.12);
		color: var(--km-danger);
	}

	.link-button {
		background: none;
		color: var(--km-accent);
		border: none;
		padding: 0;
	}

	.link-button:hover {
		background: none;
		text-decoration: underline;
	}

	table {
		width: 100%;
		border-collapse: collapse;
		background: var(--km-surface);
		color: var(--km-text);
		border: 1px solid var(--km-border);
		border-radius: 0.375rem;
		overflow: hidden;
	}

	th,
	td {
		text-align: left;
		padding: 0.625rem 0.75rem;
		font-size: 0.875rem;
		border-bottom: 1px solid var(--km-divider-soft);
	}

	th {
		color: var(--km-text-muted);
		font-weight: 500;
		background: var(--km-surface-sunk);
	}

	td {
		color: var(--km-text-strong);
	}

	.disabled-row td {
		color: var(--km-text-dim);
	}

	.edit-row td {
		background: var(--km-surface-sunk);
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
		color: var(--km-text-dim);
	}

	.edit-grid input {
		padding: 0.5rem;
		border: 1px solid var(--km-border);
		border-radius: 0.25rem;
		font-size: 0.875rem;
		color: var(--km-text-strong);
		background: var(--km-surface);
		/* dark native pickers (the date field's calendar + its indicator icon) */
		color-scheme: dark;
	}

	.flags {
		display: flex;
		align-items: end;
		gap: 1rem;
	}

	.devices-fieldset {
		border: 1px solid var(--km-border);
		border-radius: 0.25rem;
		padding: 0.75rem;
		margin-bottom: 0.75rem;
	}

	.devices-fieldset legend {
		font-size: 0.8125rem;
		color: var(--km-text-dim);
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
		color: var(--km-text-dim);
		margin: 0;
	}

	.form-error {
		color: var(--km-danger);
		font-size: 0.875rem;
		margin: 0.5rem 0 0;
	}

	@media (max-width: 1023px) {
		.field-row input[type='text'],
		.field-row input[type='password'] {
			flex: 1 1 100%;
			min-width: 0;
		}
		button {
			min-height: 34px;
		}
		/* The accounts table scrolls horizontally (.tscroll); the expanded editor
		   sticks to the scrollport's left edge and caps at ~viewport width, so it
		   is usable without chasing it across the wide table. */
		.edit-wrap {
			position: sticky;
			left: 0;
			max-width: calc(100vw - 3rem);
		}
		.edit-grid,
		.device-list {
			grid-template-columns: 1fr;
		}
	}
</style>
