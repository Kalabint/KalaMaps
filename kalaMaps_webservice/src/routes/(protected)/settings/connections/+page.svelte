<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/stores';
	import { confirmSubmit, keepPage, lostSubmit } from '$lib/utils/forms';
	import type { PageData, ActionData } from './$types';
	import TraccarGuide from './TraccarGuide.svelte';
	import PhoneGuide from './PhoneGuide.svelte';
	import MessageTargets from './MessageTargets.svelte';
	import TokenTestResult from './TokenTestResult.svelte';
	import { TOKEN_WARN_DAYS, day, daysLeft } from './tokenExpiry';
	import { ago } from './ago';
	import './connections.css';

	/** A pre-generated, opaque server hash (12 lowercase hex chars). It's an
	 * editable default — the admin can keep it or type their own — there to set the
	 * expectation that this is an internal id, not something they need to invent. */
	function genServerHash(): string {
		const b = new Uint8Array(6);
		crypto.getRandomValues(b);
		return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
	}

	export let data: PageData;
	export let form: ActionData;

	type ConnView = PageData['connections'][number];

	// Data-source health for the status dot. err (red, token 401) outranks everything —
	// it is the actionable one. none = the row is OIDC-only, so no data-source dot applies.
	type Status = { level: 'ok' | 'warn' | 'err' | 'off' | 'none'; label: string; detail?: string };
	function statusOf(c: ConnView): Status {
		if (!c.apiUrl) return { level: 'none', label: 'Login only' };
		if (c.lastAuthError)
			return {
				level: 'err',
				label: 'Token rejected',
				detail: `since ${ago(c.lastAuthError)}`
			};
		if (c.enabled && !c.hasServiceToken) return { level: 'warn', label: 'No token' };
		const left = daysLeft(c.tokenExpiresAt);
		if (left !== null && left <= 0)
			return { level: 'err', label: 'Token expired', detail: day(c.tokenExpiresAt!) };
		if (left !== null && left <= TOKEN_WARN_DAYS)
			return {
				level: 'warn',
				label: `Token expires in ${left} day${left === 1 ? '' : 's'}`,
				detail: day(c.tokenExpiresAt!)
			};
		if (!c.enabled) return { level: 'off', label: 'Off' };
		const reach = c.deviceCount
			? `${c.deviceCount} device${c.deviceCount === 1 ? '' : 's'}`
			: 'no devices yet';
		const fresh = c.lastFixtime ? `last fix ${ago(c.lastFixtime)}` : 'no data yet';
		return { level: 'ok', label: 'Working', detail: `${reach} · ${fresh}` };
	}

	type Draft = {
		serverId: string;
		name: string;
		apiUrl: string;
		internalBase: string;
		oidcIssuer: string;
		oidcClientId: string;
		oidcRedirectUri: string;
		oidcEnabled: boolean;
		enabled: boolean;
	};

	const empty = (): Draft => ({
		serverId: '',
		name: '',
		apiUrl: '',
		internalBase: '',
		oidcIssuer: '',
		oidcClientId: '',
		oidcRedirectUri: '',
		oidcEnabled: false,
		enabled: false
	});

	let draft: Draft = empty();
	let editing = false;

	// ── The token test in the form ──
	type TokenTest = NonNullable<NonNullable<ActionData>['tokenTest']>;
	let tokenValue = '';
	let tokenTest: TokenTest | null = null;
	let testing = false;

	// ── The guide (TraccarGuide): a new connection, or a new token for one ──
	let guide: { connection: ConnView | null; newServerId: string } | null = null;
	function startGuide(connection: ConnView | null) {
		reset();
		guide = { connection, newServerId: genServerHash() };
	}
	// ?guide=1 (the map's and the empty pages' "Connect Traccar") opens the guide at once.
	onMount(() => {
		const g = $page.url.searchParams.get('guide');
		if (g === '1') startGuide(null);
	});
	/** Whether a row's token is rejected, expired or close to its expiry. */
	function tokenNeedsRenewal(c: ConnView): boolean {
		const left = daysLeft(c.tokenExpiresAt);
		return !!c.apiUrl && (!!c.lastAuthError || (left !== null && left <= TOKEN_WARN_DAYS));
	}

	function clearTest() {
		tokenValue = '';
		tokenTest = null;
	}
	// The add/edit form is hidden until the user opens it (Add server / Edit) — the
	// page is normally just the connection list.
	let showForm = false;

	function edit(c: ConnView) {
		draft = {
			serverId: c.serverId,
			name: c.name,
			apiUrl: c.apiUrl ?? '',
			internalBase: c.internalBase ?? '',
			oidcIssuer: c.oidcIssuer ?? '',
			oidcClientId: c.oidcClientId ?? '',
			oidcRedirectUri: c.oidcRedirectUri ?? '',
			oidcEnabled: c.oidcEnabled,
			enabled: c.enabled
		};
		editing = true;
		showForm = true;
		guide = null;
		clearTest();
	}
	function addNew() {
		draft = empty();
		draft.serverId = genServerHash();
		editing = false;
		showForm = true;
		guide = null;
		clearTest();
	}
	function reset() {
		draft = empty();
		draft.serverId = genServerHash();
		editing = false;
		showForm = false;
		clearTest();
	}
</script>

<svelte:head>
	<title>KalaMaps - Connections</title>
</svelte:head>

<div class="settings-content page conn-page">
	<div class="ch">
		<h3>Connections</h3>
	</div>
	<p class="ch-sub">
		Positions come from Traccar servers and phones. Traccar also signs people in.
	</p>

	<div class="blk" id="traccar">
		<div class="blk-head">
			<div class="lhs">
				<h4>Traccar</h4>
				<span class="src">km_connections</span>
			</div>
			<span class="rhs"
				><span>{data.connections.length} server{data.connections.length === 1 ? '' : 's'}</span
				></span
			>
		</div>
		<p class="blk-desc">
			Traccar servers KalaMaps loads positions from and signs people in through.
			<span class="internal"
				>One row can be a data source, an OIDC identity provider, or both. The loader reads the
				data-source token; the login page reads the OIDC config. Secrets are write-only: a blank
				secret field keeps the stored value.</span
			>
		</p>

		{#each data.duplicates as d (d.serverA + d.serverB)}
			<p class="msg err">
				“{d.serverA}” and “{d.serverB}” share {d.sharedDevices} devices with the same identifier: probably
				the same Traccar connected twice. Disable one of them. Their positions are loaded twice and counted
				twice in the statistics; correcting that needs “Rebuild the statistics” under Services.
			</p>
		{/each}

		{#if form?.saveError}<p class="msg err">{form.saveError}</p>{/if}
		{#if form?.deleteError}<p class="msg err">{form.deleteError}</p>{/if}
		{#if form?.syncError}<p class="msg err">{form.syncError}</p>{/if}
		{#if form?.coverageError}<p class="msg err">{form.coverageError}</p>{/if}
		{#if form?.saved}<p class="msg ok">Saved “{form.saved}”.</p>{/if}
		{#if form?.oidcError}
			<div class="msg err">
				<p>Login through this connection does not work: {form.oidcError}</p>
				<p class="quiet">
					Accounts are tied to the issuer. Before changing it, read “Traccar login button missing”
					in the troubleshooting guide, or everyone gets a new account at the next login.
				</p>
			</div>
		{/if}
		{#if form?.deleted}<p class="msg ok">Deleted “{form.deleted}”.</p>{/if}
		{#if form?.synced}
			{#if form.userSyncError}
				<p class="msg err">Devices synced, but users failed: {form.userSyncError}</p>
			{/if}
			<div class="msg ok">
				<p>
					Synced “{form.serverId}”: {form.devices} device{form.devices === 1 ? '' : 's'}
					({form.newDevices.length} new){#if !form.usersUnavailable && !form.userSyncError}, {form.users}
						user{form.users === 1 ? '' : 's'} ({form.usersCreated} new{form.pendingApproval
							? ', pending approval'
							: ''}), {form.grants} device grant{form.grants === 1 ? '' : 's'}{/if}.
				</p>
				{#if form.usersUnavailable}
					<p class="quiet">
						Users not synced: this connection has no identity provider (OIDC) filled in.
					</p>
				{/if}
				{#if form.usersSkipped > 0 || form.grantErrors > 0}
					<p class="quiet">
						{#if form.usersSkipped > 0}{form.usersSkipped} user{form.usersSkipped === 1 ? '' : 's'} skipped
							(username taken by another connection).{/if}
						{#if form.grantErrors > 0}Device grants failed for {form.grantErrors} user{form.grantErrors ===
							1
								? ''
								: 's'}.{/if}
					</p>
				{/if}
				{#if form.newDevices.length > 0}
					<div class="onboard">
						<p>
							{form.newDevices.length} new device{form.newDevices.length === 1 ? '' : 's'} arrived switched
							off. What should KalaMaps load for {form.newDevices.length === 1 ? 'it' : 'them'}?
						</p>
						<p class="quiet">
							{form.newDevices
								.slice(0, 5)
								.map((d) => d.name)
								.join(', ')}{form.newDevices.length > 5
								? ` +${form.newDevices.length - 5} more`
								: ''}
						</p>
						<form method="POST" action="?/coverage" use:enhance={keepPage}>
							<input type="hidden" name="serverId" value={form.serverId} />
							{#each form.newDevices as d (d.id)}
								<input type="hidden" name="deviceIds" value={d.id} />
							{/each}
							<label class="h3-optin">
								<input type="checkbox" name="h3" />
								Also use {form.newDevices.length === 1 ? 'it' : 'them'} for the statistics
							</label>
							<div class="choices">
								<button type="submit" class="abtn" name="mode" value="all">Everything</button>
								<button type="submit" class="abtn" name="mode" value="window"
									>Last {form.windowDays} days</button
								>
								<a href="/settings/devices">Decide per device later</a>
							</div>
						</form>
					</div>
				{/if}
			</div>
		{/if}
		{#if form?.coverageApplied !== undefined}
			<p class="msg ok">
				{form.coverageApplied} device{form.coverageApplied === 1 ? '' : 's'} set to {form.coverageMode ===
				'all'
					? 'Everything'
					: `Last ${form.windowDays} days`}{form.h3Applied ? ', statistics on' : ''}.
			</p>
		{/if}

		{#if data.connections.length === 0}
			<p class="empty">No connection yet.</p>
		{:else}
			<div class="tscroll km-scroll">
				<table class="dtable conns">
					<thead>
						<tr>
							<th>Server</th>
							<th>Used for</th>
							<th>Status</th>
							<th><span class="sr-only">Actions</span></th>
						</tr>
					</thead>
					<tbody>
						{#each data.connections as c (c.serverId)}
							{@const st = statusOf(c)}
							<tr class:err={st.level === 'err'}>
								<td class="c-ident">
									<div class="ident">
										<span class="dot {st.level}" title={st.label}></span>
										<div class="ident-text">
											<span class="name">{c.name || c.serverId}</span>
											{#if c.name}<span class="slug internal">{c.serverId}</span>{/if}
										</div>
									</div>
								</td>
								<td class="c-uses">
									<div class="uses">
										{#if c.apiUrl}<span class:off={!c.enabled}
												>Positions{c.enabled ? '' : ' off'}</span
											>{/if}
										{#if c.oidcIssuer}<span class:off={!c.oidcEnabled}
												>Login{c.oidcEnabled ? '' : ' off'}</span
											>{/if}
									</div>
									<div class="roles internal">
										{#if c.apiUrl}
											<span class="tag" class:on={c.enabled}>data{c.enabled ? '' : ' (off)'}</span>
										{/if}
										{#if c.oidcIssuer}
											<span class="tag" class:on={c.oidcEnabled}
												>oidc{c.oidcEnabled ? '' : ' (off)'}</span
											>
										{/if}
										{#if c.hasServiceToken}<span class="tag key">token</span>{/if}
										{#if c.hasOidcSecret}<span class="tag key">secret</span>{/if}
									</div>
								</td>
								<td class="c-status">
									<div class="status {st.level}">
										{st.label}{#if st.detail}{` · ${st.detail}`}{/if}
									</div>
									{#if tokenNeedsRenewal(c)}
										<button type="button" class="abtn remedy" on:click={() => startGuide(c)}
											>Renew token</button
										>
									{/if}
								</td>
								<td class="c-acts">
									<div class="acts-row">
										<button type="button" class="abtn" on:click={() => edit(c)}>Edit</button>
										{#if c.apiUrl}
											<form method="POST" action="?/sync" use:enhance={keepPage}>
												<input type="hidden" name="serverId" value={c.serverId} />
												<button
													type="submit"
													class="abtn"
													title="Pull devices and users from this Traccar">Sync</button
												>
											</form>
										{/if}
										<form
											method="POST"
											action="?/delete"
											use:enhance={confirmSubmit(
												{
													title: `Delete the connection “${c.name || c.serverId}”?`,
													body: 'Its service token and login settings are removed. Devices and positions already loaded stay.',
													confirm: 'Delete',
													danger: true
												},
												() =>
													async ({ result, update }) => {
														if (lostSubmit(result)) return;
														await update();
														reset();
													}
											)}
										>
											<input type="hidden" name="serverId" value={c.serverId} />
											<button type="submit" class="abtn danger">Delete</button>
										</form>
									</div>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}

		{#if guide}
			{#key guide}
				<TraccarGuide
					connection={guide.connection}
					newServerId={guide.newServerId}
					onclose={() => (guide = null)}
				/>
			{/key}
		{:else if !showForm}
			<div class="acts starts">
				<button type="button" class="btn btn-accent" on:click={() => startGuide(null)}
					>Connect Traccar</button
				>
				<button type="button" class="btn btn-ghost" on:click={addNew}>Add by form</button>
			</div>
		{:else}
			<section class="card editor">
				<div class="card-head">
					<h2>{editing ? `Edit “${draft.name || draft.serverId}”` : 'Add connection'}</h2>
					<button type="button" class="card-x" on:click={reset} aria-label="Close the form"
						>✕</button
					>
				</div>
				<form
					method="POST"
					action="?/save"
					use:enhance={({ action }) => {
						// "Test token" posts this same form to ?/testToken: its answer stays in
						// the guide, and the form stays open as it is.
						const test = action.search === '?/testToken';
						if (test) testing = true;
						return async ({ result, update }) => {
							if (test) {
								testing = false;
								tokenTest =
									result.type === 'success' && result.data?.tokenTest
										? (result.data.tokenTest as TokenTest)
										: { ok: false, error: 'The test could not be run.', expiresAt: null };
								return;
							}
							if (lostSubmit(result)) return;
							await update({ reset: false });
							if (result.type === 'success') reset();
						};
					}}
				>
					<label class="fld">
						<span>Name</span>
						<input
							name="name"
							bind:value={draft.name}
							placeholder="Display name"
							autocomplete="off"
						/>
					</label>

					<fieldset>
						<legend>Positions</legend>
						<label class="fld">
							<span>Traccar address</span>
							<input
								name="apiUrl"
								bind:value={draft.apiUrl}
								placeholder="http://traccar_server:8082/api"
								autocomplete="off"
							/>
						</label>
						<label class="fld">
							<span>Service token</span>
							<input
								name="serviceToken"
								type="password"
								bind:value={tokenValue}
								on:input={() => (tokenTest = null)}
								placeholder={editing
									? '•••• (blank keeps current)'
									: 'read-only service-user token'}
								autocomplete="new-password"
							/>
						</label>
						<div class="token-test">
							<button type="submit" class="abtn" formaction="?/testToken" disabled={testing}
								>{testing ? 'Testing…' : 'Test token'}</button
							>
							{#if editing && !tokenValue}<small class="hint">Tests the stored token.</small>{/if}
						</div>
						{#if tokenTest}<TokenTestResult test={tokenTest} />{/if}
						<label class="switch">
							<span class="toggle sm">
								<input type="checkbox" name="enabled" bind:checked={draft.enabled} />
								<span class="track"></span><span class="thumb"></span>
							</span>
							Load positions from this server
						</label>
					</fieldset>

					<fieldset>
						<legend>Login through Traccar</legend>
						<label class="fld">
							<span>Issuer</span>
							<input
								name="oidcIssuer"
								bind:value={draft.oidcIssuer}
								placeholder="https://traccar.example/api/oidc"
								autocomplete="off"
							/>
						</label>
						<label class="fld">
							<span>Client id</span>
							<input name="oidcClientId" bind:value={draft.oidcClientId} autocomplete="off" />
						</label>
						<label class="fld">
							<span>Client secret</span>
							<input
								name="oidcClientSecret"
								type="password"
								placeholder={editing ? '•••• (blank keeps current)' : ''}
								autocomplete="new-password"
							/>
						</label>
						<label class="fld">
							<span>Redirect URI</span>
							<input
								name="oidcRedirectUri"
								bind:value={draft.oidcRedirectUri}
								placeholder="https://host/auth/callback"
								autocomplete="off"
							/>
						</label>
						<label class="switch">
							<span class="toggle sm">
								<input type="checkbox" name="oidcEnabled" bind:checked={draft.oidcEnabled} />
								<span class="track"></span><span class="thumb"></span>
							</span>
							Show the Traccar login button
						</label>
					</fieldset>

					<!-- Closed by default; its fields are submitted with the form all the same. -->
					<details class="advanced">
						<summary>Advanced</summary>
						<label class="fld">
							<span>Server hash</span>
							<input
								name="serverId"
								bind:value={draft.serverId}
								readonly={editing}
								autocomplete="off"
							/>
							{#if !editing}<small class="hint">Internal id, generated automatically.</small>{/if}
						</label>
						<label class="fld">
							<span>Internal base</span>
							<input
								name="internalBase"
								bind:value={draft.internalBase}
								placeholder="container-to-container address (optional)"
								autocomplete="off"
							/>
						</label>
					</details>

					<div class="acts">
						<button type="submit" class="btn btn-accent"
							>{editing ? 'Save changes' : 'Add connection'}</button
						>
						<button type="button" class="btn btn-ghost" on:click={reset}>Cancel</button>
					</div>
				</form>
			</section>
		{/if}
	</div>

	<PhoneGuide
		origin={$page.url.origin}
		autoRegister={data.autoRegister}
		phones={data.phones}
		qrParams={data.qrParams}
		startAdding={$page.url.searchParams.get('guide') === 'phone'}
		startEditId={$page.url.searchParams.has('edit')
			? parseInt($page.url.searchParams.get('edit') ?? '', 10) || 0
			: null}
		onadded={() => invalidateAll()}
		onedited={() => invalidateAll()}
	/>

	<MessageTargets />
</div>

<style>
	/* Width, centring and edge padding come from .settings-content (settings.css); cards,
	   fields, buttons and messages from connections.css. */
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
		white-space: nowrap;
	}
	.msg .quiet {
		margin-top: 0.25rem;
		font-size: 0.8rem;
		opacity: 0.75;
	}
	.onboard {
		margin-top: 0.5rem;
		padding-top: 0.5rem;
		border-top: 1px solid var(--km-grey-25);
	}
	.h3-optin {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		margin-top: 0.5rem;
		font-size: 0.9rem;
	}
	.choices {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		flex-wrap: wrap;
		margin-top: 0.4rem;
	}
	.choices a {
		font-size: 0.8rem;
		color: inherit;
		opacity: 0.75;
	}
	.empty {
		margin: 0;
		color: var(--km-text-muted);
		font-style: italic;
		font-size: 13px;
	}
	.starts {
		margin-top: 14px;
	}

	/* ===== The connection table ===== */
	.conns tr.err {
		background: var(--km-wash-red-05);
	}
	.ident {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.ident-text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.name {
		font-weight: 600;
		color: var(--km-text-strong);
	}
	.slug {
		font-family: ui-monospace, Menlo, monospace;
		font-size: 11px;
		color: var(--km-text-muted);
	}
	.dot {
		width: 9px;
		height: 9px;
		border-radius: 50%;
		flex: 0 0 auto;
		background: var(--km-text-faint);
	}
	.dot.ok {
		background: var(--km-ok-mid);
	}
	.dot.warn {
		background: var(--km-warn-dot);
	}
	.dot.err {
		background: var(--km-danger-dot);
	}
	.dot.off {
		background: var(--km-text-faint);
		opacity: 0.5;
	}
	.dot.none {
		background: transparent;
		border: 1px solid var(--km-grey-40);
	}
	.uses {
		display: flex;
		gap: 0.75rem;
		font-size: 13px;
	}
	.uses .off {
		color: var(--km-text-muted);
	}
	/* With internal names the tags below say the same. */
	:global(.settings-shell.show-internals) .uses {
		display: none;
	}
	.roles {
		display: flex;
		gap: 0.4rem;
		flex-wrap: wrap;
	}
	.tag {
		font-size: 10.5px;
		padding: 2px 8px;
		border-radius: 9px;
		color: var(--km-text-muted);
		background: var(--km-surface-raised);
	}
	.tag.on {
		color: var(--km-ok-text);
		background: var(--km-wash-leaf-14);
	}
	.tag.key {
		color: var(--km-link);
		background: var(--km-wash-blue-15);
	}
	.status {
		font-size: 12.5px;
		color: var(--km-text-muted);
	}
	.status.err {
		color: var(--km-danger);
	}
	.status.warn {
		color: var(--km-warn-text);
	}
	.remedy {
		margin-top: 6px;
	}
	.c-acts {
		width: 1%;
		white-space: nowrap;
	}
	.acts-row {
		display: flex;
		justify-content: flex-end;
		gap: 6px;
	}
	.acts-row form {
		display: inline;
	}

	/* ===== Add by form ===== */
	.editor form {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	fieldset {
		display: flex;
		flex-direction: column;
		gap: 12px;
		margin: 0;
		padding: 10px 16px 16px;
		border: 1px solid var(--km-divider-soft);
		border-radius: var(--km-r-sm);
	}
	legend {
		padding: 0 6px;
		font-size: 9.5px;
		font-weight: 700;
		letter-spacing: 0.7px;
		text-transform: uppercase;
		color: var(--km-text-muted);
	}
	.token-test {
		display: flex;
		align-items: center;
		gap: 0.6rem;
	}
	.token-test .hint {
		font-size: 0.75rem;
		color: var(--km-text-muted);
	}
	.advanced {
		padding: 10px 16px;
		border: 1px solid var(--km-divider-soft);
		border-radius: var(--km-r-sm);
	}
	.advanced[open] {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.advanced summary {
		cursor: pointer;
		font-size: 9.5px;
		font-weight: 700;
		letter-spacing: 0.7px;
		text-transform: uppercase;
		color: var(--km-text-muted);
	}
	.editor .acts {
		margin-top: 4px;
	}

	@media (max-width: 1023px) {
		/* Each connection is a block: name and status dot, what it is used for and its
		   state, then the actions across the width. No sideways scroll. */
		.conns,
		.conns tbody {
			display: block;
		}
		.conns thead {
			display: none;
		}
		.conns tbody tr {
			display: flex;
			flex-direction: column;
			gap: 0.5rem;
			padding: 0.75rem 0.875rem;
			border-bottom: 1px solid var(--km-divider-soft);
		}
		.conns tbody tr:last-child {
			border-bottom: none;
		}
		.conns tbody td {
			display: block;
			padding: 0;
			border: 0;
		}
		.c-acts {
			width: auto;
		}
		.acts-row {
			justify-content: flex-start;
			flex-wrap: wrap;
		}
	}
</style>
