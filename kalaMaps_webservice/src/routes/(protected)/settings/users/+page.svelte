<script lang="ts">
	import { createBurstDebounce } from '$lib/utils/follow/refineScheduler';
	import { fullDate } from '$lib/utils/dateLabels';
	import type { ActionData, PageData } from './$types';
	import { enhance } from '$app/forms';
	import { confirmSubmit, lostSubmit } from '$lib/utils/forms';
	import type { ActionResult } from '@sveltejs/kit';
	import DeviceMultiSelect from '$lib/components/DeviceMultiSelect.svelte';
	import KmDateInput from '$lib/components/KmDateInput.svelte';
	import { DATE_CEILING, dateFromDayText } from '$lib/utils/dateField';
	import { deviceRefKey } from '$lib/deviceRef';

	export let data: PageData;
	export let form: ActionData;

	type User = PageData['users'][number];

	// The server is named only where a number or a name alone does not say which device.
	$: numbers = data.devices.map((d) => d.id);
	$: names = data.devices.map((d) => d.name);
	const twice = <T,>(all: T[], one: T) => all.indexOf(one) !== all.lastIndexOf(one);
	$: choices = data.devices.map((d) => ({
		id: deviceRefKey({ serverId: d.serverId, deviceId: d.id }),
		number: d.id,
		name: d.name,
		disabled: d.disabled,
		server:
			twice(numbers, d.id) || twice(names, d.name)
				? data.serverNames[d.serverId] || d.serverId
				: undefined
	}));

	// A row expands into ONE of two panes, never a mixed form: the pencil opens the
	// attribute editor (written on Save), the Devices link opens access (written as you
	// tick). Traccar splits these across UserPage and UserConnectionsPage for the same
	// reason — a control's save semantics should never be ambiguous.
	let expanded: { id: number; pane: 'edit' | 'devices' } | null = null;

	function openPane(id: number, pane: 'edit' | 'devices') {
		const same = expanded && expanded.id === id && expanded.pane === pane;
		expanded = same ? null : { id, pane };
		resetDeviceState();
	}

	// The create form opens on demand, like a row's editor: the page is the roster.
	let creating = false;
	const focusNow = (node: HTMLElement) => node.focus();

	function createUser() {
		return async ({
			result,
			update
		}: {
			result: ActionResult;
			update: (o?: { reset?: boolean }) => Promise<void>;
		}) => {
			if (lostSubmit(result)) return;
			// A refused form keeps what was typed; a created user closes it.
			await update({ reset: false });
			if (result.type === 'success') creating = false;
		};
	}

	let search = '';
	$: q = search.trim().toLowerCase();
	$: shown = q
		? data.users.filter((u) => `${u.username} ${u.name} ${u.email}`.toLowerCase().includes(q))
		: data.users;

	function providerLabel(user: User): string {
		if (!user.oidcSub) return 'local';
		// Traccar's own provider sits at this path
		return user.oidcIssuer?.endsWith('/api/oidc') ? 'Traccar' : 'OIDC';
	}

	function isExpired(user: User): boolean {
		return user.expiresAt !== null && new Date(user.expiresAt).getTime() < Date.now();
	}

	/**
	 * A save used to look like data loss: the whole editor came back blank. Default
	 * enhance calls update(), which calls form.reset() on success — and under Svelte 5
	 * `value`/`checked` are written as DOM PROPERTIES only, so defaultValue stays ""
	 * and defaultChecked stays false; reset() therefore restores the fields to empty,
	 * not to what was rendered. The re-render that follows cannot repair it either: the
	 * value Svelte last set is unchanged, so the update short-circuits. Suppress the
	 * reset, and clear by hand the one field that must not linger — the password box.
	 */
	function saveUser(user: User) {
		return ({ formElement }: { formElement: HTMLFormElement }) =>
			async ({
				result,
				update
			}: {
				result: ActionResult;
				update: (o?: { reset?: boolean }) => Promise<void>;
			}) => {
				if (lostSubmit(result)) return;
				if (result.type === 'success') {
					const pw = formElement.querySelector<HTMLInputElement>('input[name="password"]');
					if (pw) pw.value = '';
					showSaved(user.id);
				}
				await update({ reset: false });
			};
	}

	// Success had no signal at all, which is half of why the blanking read as loss.
	// Set from the enhance callback, not a `$:` on `form`, because the dismiss timer
	// writes the very state such a block would depend on — a real reactive loop.
	let savedRow: number | null = null;
	const unmarkSaved = createBurstDebounce(() => (savedRow = null), 3000, Infinity);

	function showSaved(id: number) {
		savedRow = id;
		unmarkSaved.schedule();
	}

	// --- Device access: written as it is toggled, no Save button (Traccar's LinkField).
	// Debounced, so ticking several devices — or pressing All over the whole roster — is
	// one request rather than one per click.
	let devForm: HTMLFormElement | null = null;
	const devSubmit = createBurstDebounce(
		() => {
			if (devBusy) {
				devAgain = true; // never overlap; the tail submit carries the final state
				return;
			}
			devForm?.requestSubmit();
		},
		400,
		Infinity
	);
	let devClear: ReturnType<typeof setTimeout> | null = null;
	let devBusy = false;
	let devAgain = false; // a change arrived mid-flight; re-submit once we land
	let devState: 'idle' | 'saving' | 'saved' = 'idle';
	let devError = '';

	function resetDeviceState() {
		devSubmit.cancel();
		if (devClear) clearTimeout(devClear);
		devState = 'idle';
		devError = '';
		devAgain = false;
	}

	function onDevicesChange() {
		devSubmit.schedule();
	}

	function saveDevices() {
		devBusy = true;
		devState = 'saving';
		devError = '';
		if (devClear) clearTimeout(devClear);
		return async ({
			result,
			update
		}: {
			result: ActionResult;
			update: (o?: { reset?: boolean }) => Promise<void>;
		}) => {
			devBusy = false;
			if (lostSubmit(result)) {
				devState = 'idle';
				devAgain = false;
				return;
			}
			if (result.type === 'failure') {
				devError = String(result.data?.devicesError ?? 'Change refused');
				devState = 'idle';
			} else {
				devState = 'saved';
				devClear = setTimeout(() => (devState = 'idle'), 3000);
			}
			await update({ reset: false });
			if (devAgain) {
				devAgain = false;
				devForm?.requestSubmit();
			}
		};
	}
</script>

<svelte:head>
	<title>KalaMaps - Users</title>
</svelte:head>

<div class="settings-content users-page">
	<div class="ch" class:alone={!data.userSync}>
		<h3>Users</h3>
	</div>
	{#if data.userSync}
		{#if data.userSync.failures.length}
			{#each data.userSync.failures as f (f.serverId)}
				<p class="ch-sub failed">
					{f.users === null
						? 'Traccar users'
						: `${f.users} Traccar user${f.users === 1 ? '' : 's'}`} of “{f.name}” not added: {f.reason}
				</p>
			{/each}
		{:else}
			<p class="ch-sub">
				New Traccar users are added every {data.userSync.minutes === 1
					? 'minute'
					: `${data.userSync.minutes} minutes`}{data.userSync.autoEnable
					? '.'
					: ', disabled until you enable them.'}
			</p>
		{/if}
	{/if}

	<section>
		{#if form && 'created' in form && form.created}
			<p class="form-ok">User “{form.created}” created.</p>
		{/if}
		{#if form && 'updateError' in form && form.updateError}
			<p class="form-error">{form.updateError}</p>
		{/if}
		{#if form && 'deleteError' in form && form.deleteError}
			<p class="form-error">{form.deleteError}</p>
		{/if}

		<div class="toolbar">
			<input
				class="search"
				type="search"
				placeholder="Search"
				autocomplete="off"
				bind:value={search}
			/>
			{#if !creating}
				<button type="button" on:click={() => (creating = true)}>New user</button>
			{/if}
		</div>

		{#if creating}
			<form class="create" method="POST" action="?/create" use:enhance={createUser}>
				<h2>New user</h2>
				<div class="edit-grid">
					<label>
						Username
						<input name="username" type="text" autocomplete="off" required use:focusNow />
					</label>
					<label>
						Password
						<input
							name="password"
							type="password"
							placeholder="At least 8 characters"
							autocomplete="new-password"
							minlength="8"
							required
						/>
					</label>
					<label>
						Display name
						<input name="name" type="text" placeholder="Optional" autocomplete="off" />
					</label>
					<label>
						Traccar login
						<input name="email" type="text" placeholder="Optional" autocomplete="off" />
					</label>
				</div>
				<div class="edit-actions">
					<button type="submit">Create</button>
					<button type="button" class="ghost" on:click={() => (creating = false)}>Cancel</button>
					<label class="checkbox-label"><input name="isAdmin" type="checkbox" /> Admin</label>
				</div>
				{#if form && 'createError' in form && form.createError}
					<p class="form-error">{form.createError}</p>
				{/if}
			</form>
		{/if}

		<div class="tscroll km-scroll page-list">
			<table>
				<thead>
					<tr>
						<th>Username</th>
						<th>Name</th>
						<th>Traccar login</th>
						<th>Provider</th>
						<th>Admin</th>
						<th>Disabled</th>
						<th>Expiration</th>
						<th>Devices</th>
						<th></th>
					</tr>
				</thead>
				<tbody>
					{#each shown as user (user.id)}
						<tr class:disabled-row={user.disabled}>
							<td>{user.username}</td>
							<td>{user.name}</td>
							<td>{user.email}</td>
							<td>{providerLabel(user)}</td>
							<td>{user.isAdmin ? 'Yes' : 'No'}</td>
							<td>{user.disabled ? 'Yes' : 'No'}</td>
							<!-- The old Status column folded "expired" into its wording; with the date
							     itself on show, an elapsed one is coloured instead so nothing is lost. -->
							<td class="exp" class:expired={isExpired(user)}>
								{user.expiresAt ? fullDate(user.expiresAt.slice(0, 10)) : ''}
							</td>
							<td>
								{#if user.isAdmin}
									all
								{:else}
									<button
										type="button"
										class="link-button"
										on:click={() => openPane(user.id, 'devices')}
									>
										Show ({user.deviceKeys.length})
									</button>
								{/if}
							</td>
							<td class="acts">
								<button
									type="button"
									class="iconbtn"
									title="Edit account"
									aria-label={`Edit ${user.username}`}
									on:click={() => openPane(user.id, 'edit')}
								>
									<span class="material-icons">edit</span>
								</button>
								<form
									method="POST"
									action="?/delete"
									use:enhance={confirmSubmit({
										title: `Delete user “${user.username}”?`,
										body: 'This cannot be undone.',
										confirm: 'Delete',
										danger: true
									})}
								>
									<input type="hidden" name="id" value={user.id} />
									<button
										type="submit"
										class="iconbtn danger"
										title="Delete user"
										aria-label={`Delete ${user.username}`}
									>
										<span class="material-icons">delete</span>
									</button>
								</form>
							</td>
						</tr>

						{#if expanded && expanded.id === user.id}
							<tr class="edit-row">
								<td colspan="9">
									<div class="edit-wrap">
										{#if expanded.pane === 'edit'}
											<form method="POST" action="?/update" use:enhance={saveUser(user)}>
												<input type="hidden" name="id" value={user.id} />
												<div class="edit-grid">
													<label>
														Display name
														<input name="name" type="text" value={user.name} />
													</label>
													<label>
														Traccar login
														<input name="email" type="text" value={user.email} />
													</label>
													<label>
														New password {user.hasPassword ? '(set)' : '(none)'}
														<input
															name="password"
															type="password"
															placeholder="Leave empty to keep"
															autocomplete="new-password"
														/>
													</label>
													<label>
														Expires (empty = never)
														<KmDateInput
															dateOnly
															name="expiresAt"
															value={dateFromDayText(user.expiresAt)}
															max={DATE_CEILING}
														/>
													</label>
													<div class="flags">
														<label class="checkbox-label">
															<input name="isAdmin" type="checkbox" checked={user.isAdmin} /> Admin
														</label>
														<label class="checkbox-label">
															<input name="active" type="checkbox" checked={!user.disabled} /> Active
														</label>
														<label class="checkbox-label">
															<input
																name="passwordChange"
																type="checkbox"
																checked={!user.readonly}
															/> Password change
														</label>
													</div>
												</div>
												<div class="edit-actions">
													<button type="submit">Save</button>
													<button type="button" class="ghost" on:click={() => (expanded = null)}>
														Cancel
													</button>
													<!-- Always mounted, only faded: inserting it on save would re-flow the
													     actions row under the cursor. -->
													<span
														class="savedtag"
														class:show={savedRow === user.id}
														role="status"
														aria-live="polite">Saved</span
													>
												</div>
											</form>
										{:else}
											<!-- No Save button by design: each change is written as it is made, the
											     way Traccar's LinkField writes a permission the moment it is ticked. -->
											<form
												method="POST"
												action="?/setDevices"
												bind:this={devForm}
												use:enhance={saveDevices}
											>
												<input type="hidden" name="id" value={user.id} />
												<fieldset class="devices-fieldset">
													<legend>Device access</legend>
													{#if data.devices.length === 0}
														<p class="hint">
															No devices yet. They arrive with the first Sync under
															<a href="/settings/connections">Connections</a>.
														</p>
													{:else}
														<DeviceMultiSelect
															devices={choices}
															selected={user.deviceKeys}
															on:change={onDevicesChange}
														/>
													{/if}
												</fieldset>
												<div class="edit-actions">
													<span
														class="devstate"
														class:err={devError}
														role="status"
														aria-live="polite"
													>
														{#if devError}
															{devError}
														{:else if devState === 'saving'}
															Saving…
														{:else if devState === 'saved'}
															Saved
														{:else}
															Changes are saved as you make them
														{/if}
													</span>
													<button type="button" class="ghost" on:click={() => (expanded = null)}>
														Close
													</button>
												</div>
											</form>
										{/if}
									</div>
								</td>
							</tr>
						{/if}
					{/each}

					{#if shown.length === 0}
						<tr>
							<td colspan="9" style="color:var(--km-text-muted)">
								{data.users.length === 0 ? 'No users yet.' : `No account matches “${search}”.`}
							</td>
						</tr>
					{/if}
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

	/* No line under the heading on this page: the gap the other pages get from it. */
	.users-page .ch.alone {
		margin-bottom: 22px;
	}

	.ch-sub.failed {
		color: var(--km-danger);
		overflow-wrap: anywhere;
	}

	h2 {
		font-size: 1.125rem;
		margin: 0 0 0.75rem;
		color: var(--km-text-strong);
	}

	/* Search and "New user" on one line above the roster. */
	.toolbar {
		display: flex;
		gap: 0.5rem;
		margin-bottom: 0.75rem;
	}

	.toolbar .search {
		flex: 1 1 auto;
		margin-bottom: 0;
	}

	.toolbar button {
		white-space: nowrap;
	}

	/* The create form: the row editor's labelled grid, four fields on one line. */
	.create {
		margin-bottom: 0.75rem;
		padding: 1rem;
		background: var(--km-surface);
		border: 1px solid var(--km-border);
		border-radius: 0.375rem;
	}

	.create .edit-grid {
		grid-template-columns: repeat(4, minmax(0, 1fr));
	}

	.create .edit-grid input {
		background: var(--km-surface-sunk);
	}

	.create .edit-actions {
		margin-bottom: 0;
	}

	.edit-grid input::placeholder,
	.search::placeholder {
		color: var(--km-text-muted);
	}

	.edit-grid input:focus,
	.search:focus {
		border-color: var(--km-accent);
		outline: none;
	}

	/* Filters the rendered rows only — the roster is already fully loaded, so there is
	   nothing to fetch and no reason to debounce. */
	.search {
		width: 100%;
		box-sizing: border-box;
		margin-bottom: 0.75rem;
		padding: 0.5rem 0.625rem;
		border: 1px solid var(--km-border);
		border-radius: 0.25rem;
		font-size: 0.875rem;
		color: var(--km-text-strong);
		background: var(--km-surface-sunk);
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
		background: var(--km-accent);
		color: var(--km-on-accent);
		border: 1px solid transparent;
		border-radius: 0.25rem;
		font-size: 0.875rem;
		cursor: pointer;
	}

	button:hover {
		background: var(--km-accent-hover);
	}

	button.ghost {
		background: transparent;
		color: var(--km-text-muted);
		border-color: var(--km-border-strong);
	}

	button.ghost:hover {
		background: var(--km-surface-raised);
		color: var(--km-text-strong);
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

	/* Row actions share one cell; the delete form is display:contents so its icon sits
	   in the same flex run as the pencil instead of forming a second box. */
	.acts {
		display: flex;
		gap: 0.25rem;
		justify-content: flex-end;
	}

	.acts form {
		display: contents;
	}

	.iconbtn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: 0.25rem;
		background: none;
		border: none;
		border-radius: 0.25rem;
		color: var(--km-text-muted);
	}

	.iconbtn:hover {
		background: var(--km-surface-raised);
		color: var(--km-text-strong);
	}

	.iconbtn.danger:hover {
		background: var(--km-danger-wash);
		color: var(--km-danger);
	}

	.iconbtn .material-icons {
		font-size: 1.125rem;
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
		color: var(--km-text-muted);
	}

	.exp {
		font-variant-numeric: tabular-nums;
	}

	.exp.expired {
		color: var(--km-danger);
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
		color: var(--km-text-muted);
	}

	.edit-grid input {
		padding: 0.5rem;
		border: 1px solid var(--km-border);
		border-radius: 0.25rem;
		font-size: 0.875rem;
		color: var(--km-text-strong);
		background: var(--km-surface);
	}

	/* The expiry field, on the same ground as the inputs beside it. */
	.edit-grid {
		--km-date-background: var(--km-surface);
	}

	.flags {
		display: flex;
		flex-wrap: wrap;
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
		color: var(--km-text-muted);
		padding: 0 0.375rem;
	}

	.edit-actions {
		display: flex;
		align-items: center;
		gap: 0.625rem;
		margin-bottom: 0.75rem;
	}

	.savedtag {
		font-size: 0.8125rem;
		color: var(--km-cta);
		opacity: 0;
		transition: opacity 0.35s ease;
	}

	.savedtag.show {
		opacity: 1;
		transition-duration: var(--km-dur-fast);
	}

	/* Carries the idle hint too, so the absence of a Save button is stated rather than
	   left for the user to infer. */
	.devstate {
		flex: 1 1 auto;
		font-size: 0.8125rem;
		color: var(--km-text-muted);
	}

	.devstate.err {
		color: var(--km-danger);
	}

	.hint {
		font-size: 0.8125rem;
		color: var(--km-text-muted);
		margin: 0;
	}

	.form-error {
		color: var(--km-danger);
		font-size: 0.875rem;
		margin: 0.5rem 0 0;
	}

	.form-ok {
		color: var(--km-cta);
		font-size: 0.875rem;
		margin: 0 0 0.75rem;
	}

	@media (width < 1024px) {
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
		.create .edit-grid {
			grid-template-columns: 1fr;
		}
	}
</style>
