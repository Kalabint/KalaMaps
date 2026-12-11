<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/stores';
	import { confirmSubmit } from '$lib/utils/forms';
	import { formatDistanceToNow } from 'date-fns';
	import type { PageData, ActionData } from './$types';
	import TraccarGuide from './TraccarGuide.svelte';
	import PhoneGuide from './PhoneGuide.svelte';
	import TokenTestResult from './TokenTestResult.svelte';
	import { TOKEN_WARN_DAYS, day, daysLeft } from './tokenExpiry';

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

	function ago(iso: string): string {
		// Relative to the VIEWER's clock (Date.now). Clamp anything within 30s — or ahead of
		// the clock (a fresh fix when the viewing OS lags slightly) — to "just now", so it
		// never reads as the future.
		if (Date.now() - new Date(iso).getTime() < 30_000) return 'just now';
		return formatDistanceToNow(new Date(iso), { addSuffix: true });
	}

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
		// ?guide=phone (the map's "Add a phone") scrolls to the phone section.
		if (g === 'phone') document.getElementById('phone')?.scrollIntoView();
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

<div class="settings-content wide page">
	<div class="ch">
		<h3>Connections</h3>
	</div>
	<p class="ch-sub">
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
							.join(', ')}{form.newDevices.length > 5 ? ` +${form.newDevices.length - 5} more` : ''}
					</p>
					<form method="POST" action="?/coverage" use:enhance>
						<input type="hidden" name="serverId" value={form.serverId} />
						{#each form.newDevices as d (d.id)}
							<input type="hidden" name="deviceIds" value={d.id} />
						{/each}
						<label class="h3-optin">
							<input type="checkbox" name="h3" />
							Also use {form.newDevices.length === 1 ? 'it' : 'them'} for the statistics
						</label>
						<div class="choices">
							<button type="submit" name="mode" value="all">Everything</button>
							<button type="submit" name="mode" value="window">Last {form.windowDays} days</button>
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

	<section class="list">
		{#if data.connections.length === 0}
			<p class="empty">No connection yet.</p>
		{/if}
		{#each data.connections as c (c.serverId)}
			{@const st = statusOf(c)}
			<div class="row" class:err={st.level === 'err'}>
				<span class="dot {st.level}" title={st.label}></span>
				<div class="ident">
					<span class="name">{c.name || c.serverId}</span>
					{#if c.name}<span class="slug internal">{c.serverId}</span>{/if}
				</div>
				<div class="meta">
					<div class="uses">
						{#if c.apiUrl}<span class:off={!c.enabled}>Positions{c.enabled ? '' : ' off'}</span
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
							<span class="tag" class:on={c.oidcEnabled}>oidc{c.oidcEnabled ? '' : ' (off)'}</span>
						{/if}
						{#if c.hasServiceToken}<span class="tag key">token</span>{/if}
						{#if c.hasOidcSecret}<span class="tag key">secret</span>{/if}
					</div>
					<div class="status {st.level}">
						{st.label}{#if st.detail}{` · ${st.detail}`}{/if}
					</div>
					{#if tokenNeedsRenewal(c)}
						<div class="remedy">
							<button type="button" on:click={() => startGuide(c)}>Renew token</button>
						</div>
					{/if}
				</div>
				<div class="acts">
					<button type="button" on:click={() => edit(c)}>Edit</button>
					{#if c.apiUrl}
						<form method="POST" action="?/sync" use:enhance>
							<input type="hidden" name="serverId" value={c.serverId} />
							<button type="submit" title="Pull devices and users from this Traccar">Sync</button>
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
								async ({ update }) => {
									await update();
									reset();
								}
						)}
					>
						<input type="hidden" name="serverId" value={c.serverId} />
						<button type="submit" class="danger">Delete</button>
					</form>
				</div>
			</div>
		{/each}
	</section>

	{#if guide}
		{#key guide}
			<TraccarGuide
				connection={guide.connection}
				newServerId={guide.newServerId}
				onclose={() => (guide = null)}
			/>
		{/key}
	{:else if !showForm}
		<div class="starts">
			<button type="button" class="primary" on:click={() => startGuide(null)}
				>Connect Traccar</button
			>
			<button type="button" class="add-server" on:click={addNew}>Add by form</button>
		</div>
	{:else}
		<section class="editor">
			<h2>{editing ? `Edit “${draft.name || draft.serverId}”` : 'Add connection'}</h2>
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
						await update({ reset: false });
						if (result.type === 'success') reset();
					};
				}}
			>
				<label>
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
					<label>
						<span>Traccar address</span>
						<input
							name="apiUrl"
							bind:value={draft.apiUrl}
							placeholder="http://traccar_server:8082/api"
							autocomplete="off"
						/>
					</label>
					<label>
						<span>Service token</span>
						<input
							name="serviceToken"
							type="password"
							bind:value={tokenValue}
							on:input={() => (tokenTest = null)}
							placeholder={editing ? '•••• (blank keeps current)' : 'read-only service-user token'}
							autocomplete="new-password"
						/>
					</label>
					<div class="token-test">
						<button type="submit" formaction="?/testToken" disabled={testing}
							>{testing ? 'Testing…' : 'Test token'}</button
						>
						{#if editing && !tokenValue}<small class="hint">Tests the stored token.</small>{/if}
					</div>
					{#if tokenTest}<TokenTestResult test={tokenTest} />{/if}
					<label class="check">
						<input type="checkbox" name="enabled" bind:checked={draft.enabled} />
						<span>Load positions from this server</span>
					</label>
				</fieldset>

				<fieldset>
					<legend>Login through Traccar</legend>
					<label>
						<span>Issuer</span>
						<input
							name="oidcIssuer"
							bind:value={draft.oidcIssuer}
							placeholder="https://traccar.example"
							autocomplete="off"
						/>
					</label>
					<label>
						<span>Client id</span>
						<input name="oidcClientId" bind:value={draft.oidcClientId} autocomplete="off" />
					</label>
					<label>
						<span>Client secret</span>
						<input
							name="oidcClientSecret"
							type="password"
							placeholder={editing ? '•••• (blank keeps current)' : ''}
							autocomplete="new-password"
						/>
					</label>
					<label>
						<span>Redirect URI</span>
						<input
							name="oidcRedirectUri"
							bind:value={draft.oidcRedirectUri}
							placeholder="https://host/auth/callback"
							autocomplete="off"
						/>
					</label>
					<label class="check">
						<input type="checkbox" name="oidcEnabled" bind:checked={draft.oidcEnabled} />
						<span>Show the Traccar login button</span>
					</label>
				</fieldset>

				<!-- Closed by default; its fields are submitted with the form all the same. -->
				<details class="advanced">
					<summary>Advanced</summary>
					<label>
						<span>Server hash</span>
						<input
							name="serverId"
							bind:value={draft.serverId}
							readonly={editing}
							autocomplete="off"
						/>
						{#if !editing}<small class="hint">Internal id, generated automatically.</small>{/if}
					</label>
					<label>
						<span>Internal base</span>
						<input
							name="internalBase"
							bind:value={draft.internalBase}
							placeholder="container-to-container address (optional)"
							autocomplete="off"
						/>
					</label>
				</details>

				<div class="formacts">
					<button type="submit" class="primary"
						>{editing ? 'Save changes' : 'Add connection'}</button
					>
					<button type="button" on:click={reset}>Cancel</button>
				</div>
			</form>
		</section>
	{/if}

	<PhoneGuide origin={$page.url.origin} autoRegister={data.autoRegister} />
</div>

<style>
	/* Width, centring and edge padding come from .settings-content (settings.css). */
	.msg {
		padding: 0.5rem 0.75rem;
		border-radius: 6px;
		margin: 0.5rem 0;
		font-size: 0.9rem;
	}
	.msg.err {
		background: rgba(220, 60, 60, 0.15);
		color: #e88;
	}
	.msg.ok {
		background: rgba(60, 180, 90, 0.15);
		color: #8d8;
	}
	.msg p {
		margin: 0;
	}
	.token-test {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		margin: 0.4rem 0;
	}
	.starts {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		margin-top: 1rem;
	}
	.starts button {
		white-space: nowrap;
		padding: 0.5rem 1rem;
	}
	/* Beside the guide's button the form's is one of two, not the full-width row it is alone. */
	.starts button.add-server {
		width: auto;
		margin-top: 0;
		padding: 0.5rem 1rem;
	}
	.msg .quiet {
		margin-top: 0.25rem;
		font-size: 0.8rem;
		opacity: 0.75;
	}
	.onboard {
		margin-top: 0.5rem;
		padding-top: 0.5rem;
		border-top: 1px solid rgba(128, 128, 128, 0.25);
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
		opacity: 0.6;
		font-style: italic;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 0.85rem;
		padding: 0.6rem 0.5rem;
		border-bottom: 1px solid rgba(128, 128, 128, 0.2);
	}
	.row.err {
		background: rgba(220, 80, 80, 0.06);
	}
	.dot {
		width: 9px;
		height: 9px;
		border-radius: 50%;
		flex: 0 0 auto;
		background: #888;
	}
	.dot.ok {
		background: #3fb56a;
	}
	.dot.warn {
		background: #e0922f;
	}
	.dot.err {
		background: #e05555;
	}
	.dot.off {
		background: #888;
		opacity: 0.5;
	}
	.dot.none {
		background: transparent;
		border: 1px solid rgba(128, 128, 128, 0.4);
	}
	.meta {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		min-width: 0;
	}
	.status {
		font-size: 0.78rem;
		opacity: 0.75;
	}
	.status.err {
		color: #e88;
		opacity: 1;
	}
	.status.warn {
		color: #e0922f;
		opacity: 1;
	}
	.remedy {
		font-size: 0.74rem;
		opacity: 0.7;
	}
	.ident {
		display: flex;
		flex-direction: column;
		min-width: 9rem;
	}
	.name {
		font-weight: 600;
	}
	.slug {
		font-family: monospace;
		font-size: 0.8rem;
		opacity: 0.7;
	}
	.uses {
		display: flex;
		gap: 0.75rem;
		font-size: 0.85rem;
	}
	.uses .off {
		opacity: 0.55;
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
		font-size: 0.72rem;
		padding: 0.1rem 0.45rem;
		border-radius: 999px;
		background: rgba(128, 128, 128, 0.2);
		opacity: 0.7;
	}
	.tag.on {
		background: rgba(60, 160, 90, 0.25);
		opacity: 1;
	}
	.tag.key {
		background: rgba(120, 120, 200, 0.25);
		opacity: 0.9;
	}
	.acts {
		display: flex;
		gap: 0.4rem;
	}
	.acts form {
		display: inline;
	}
	button {
		cursor: pointer;
		padding: 0.35rem 0.7rem;
		border-radius: 6px;
		border: 1px solid rgba(128, 128, 128, 0.4);
		background: transparent;
		color: inherit;
		font-size: 0.85rem;
	}
	button.primary {
		background: rgba(70, 120, 220, 0.9);
		border-color: transparent;
		color: #fff;
	}
	button.add-server {
		display: block;
		width: 100%;
		margin-top: 0.75rem;
		padding: 0.55rem;
		border-style: dashed;
		color: var(--km-text-dim, #99a);
	}
	button.add-server:hover {
		border-color: rgba(70, 120, 220, 0.7);
		color: inherit;
	}
	button.danger {
		border-color: rgba(220, 80, 80, 0.5);
		color: #e88;
	}
	.editor {
		margin-top: 1.5rem;
	}
	fieldset {
		border: 1px solid rgba(128, 128, 128, 0.25);
		border-radius: 8px;
		margin: 0.75rem 0;
		padding: 0.5rem 1rem 1rem;
	}
	legend {
		padding: 0 0.4rem;
		font-size: 0.8rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		opacity: 0.7;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		margin: 0.6rem 0;
		font-size: 0.85rem;
	}
	label > span {
		opacity: 0.8;
	}
	.hint {
		opacity: 0.55;
		font-size: 0.75rem;
		line-height: 1.3;
	}
	label.check {
		flex-direction: row;
		align-items: center;
		gap: 0.5rem;
	}
	input:not([type='checkbox']) {
		padding: 0.4rem 0.55rem;
		border-radius: 6px;
		border: 1px solid rgba(128, 128, 128, 0.4);
		background: rgba(128, 128, 128, 0.08);
		color: inherit;
		font: inherit;
	}
	input[readonly] {
		opacity: 0.6;
	}
	.advanced {
		margin: 0.75rem 0;
		padding: 0.5rem 1rem;
		border: 1px solid rgba(128, 128, 128, 0.25);
		border-radius: 8px;
	}
	.advanced summary {
		cursor: pointer;
		font-size: 0.8rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		opacity: 0.7;
	}
	.formacts {
		display: flex;
		gap: 0.6rem;
		margin-top: 0.5rem;
	}

	@media (max-width: 1023px) {
		/* Connection rows wrap: dot + ident on the first line, meta and actions
		   each on their own full-width line below. */
		.row {
			flex-wrap: wrap;
			row-gap: 0.4rem;
		}
		.ident {
			flex: 1 1 auto;
			min-width: 0;
		}
		.meta {
			flex: 1 1 100%;
		}
		.acts {
			flex-basis: 100%;
			flex-wrap: wrap;
		}
		button {
			min-height: 34px;
		}
	}
</style>
