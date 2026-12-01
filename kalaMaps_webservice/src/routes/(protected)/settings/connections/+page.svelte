<script lang="ts">
	import { enhance } from '$app/forms';
	import { formatDistanceToNow } from 'date-fns';
	import type { PageData, ActionData } from './$types';
	import { dayLabel } from '$lib/utils/dayLabel';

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

	/** A service token this close to its expiry is flagged in the list. */
	const TOKEN_WARN_DAYS = 14;
	const day = (iso: string) => dayLabel(new Date(iso));
	/** Whole days until `iso`, 0 or less once it has passed; null without a date. */
	function daysLeft(iso: string | null): number | null {
		return iso ? Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000) : null;
	}

	// Data-source health for the status dot. err (red, token 401) outranks everything —
	// it is the actionable one. none = the row is OIDC-only, so no data-source dot applies.
	type Status = { level: 'ok' | 'warn' | 'err' | 'off' | 'none'; label: string; detail?: string };
	function statusOf(c: ConnView): Status {
		if (!c.apiUrl) return { level: 'none', label: 'not a data source' };
		if (c.lastAuthError)
			return {
				level: 'err',
				label: 'token rejected (401)',
				detail: `since ${ago(c.lastAuthError)}`
			};
		if (c.enabled && !c.hasServiceToken) return { level: 'warn', label: 'enabled but no token' };
		const left = daysLeft(c.tokenExpiresAt);
		if (left !== null && left <= 0)
			return { level: 'err', label: 'token expired', detail: day(c.tokenExpiresAt!) };
		if (left !== null && left <= TOKEN_WARN_DAYS)
			return {
				level: 'warn',
				label: `token expires in ${left} day${left === 1 ? '' : 's'}`,
				detail: day(c.tokenExpiresAt!)
			};
		if (!c.enabled) return { level: 'off', label: 'disabled' };
		const reach = c.deviceCount
			? `${c.deviceCount} device${c.deviceCount === 1 ? '' : 's'}`
			: 'no devices yet';
		const fresh = c.lastFixtime ? `last fix ${ago(c.lastFixtime)}` : 'no data yet';
		return { level: 'ok', label: 'healthy', detail: `${reach} · ${fresh}` };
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

	// ── Service token guide ──
	type TokenTest = NonNullable<NonNullable<ActionData>['tokenTest']>;
	/** The address Traccar is opened at in a browser: its token page is linked from the guide. */
	let traccarAddress = '';
	let tokenValue = '';
	let tokenTest: TokenTest | null = null;
	let testing = false;
	const stripApi = (url: string) =>
		url
			.trim()
			.replace(/\/+$/, '')
			.replace(/\/api$/, '');
	// Until typed in, the guide's address follows the issuer (a browser address), else the API URL.
	// /settings/preferences is where Traccar's web app creates tokens (6.16 and 6.18).
	$: suggestedAddress = stripApi(draft.oidcIssuer || draft.apiUrl);
	$: tokenPage = /^https?:\/\//i.test(traccarAddress || suggestedAddress)
		? `${stripApi(traccarAddress || suggestedAddress)}/settings/preferences`
		: null;
	function clearGuide() {
		traccarAddress = '';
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
		clearGuide();
	}
	function addNew() {
		draft = empty();
		draft.serverId = genServerHash();
		editing = false;
		showForm = true;
		clearGuide();
	}
	function reset() {
		draft = empty();
		draft.serverId = genServerHash();
		editing = false;
		showForm = false;
		clearGuide();
	}
</script>

<svelte:head>
	<title>KalaMaps - Connections</title>
</svelte:head>

<div class="settings-content page">
	<header>
		<h1>Connections</h1>
		<p class="sub">
			External systems KalaMaps talks to — a Traccar data source and/or an OIDC identity provider.
			One row can be both. The loader reads the data-source token; the login page reads the OIDC
			config. Secrets are write-only: leave a secret field blank to keep the stored value.
		</p>
	</header>

	{#each data.duplicates as d (d.serverA + d.serverB)}
		<p class="msg err">
			“{d.serverA}” and “{d.serverB}” share {d.sharedDevices} devices with the same identifier — almost
			certainly the same Traccar enabled twice. Disable one: the overlap is ingested twice and double-counted
			in the h3 statistics (fixing that afterwards needs a full h3 rebuild).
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
					Users not synced — this connection has no OIDC issuer to key accounts to.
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
							Also feed {form.newDevices.length === 1 ? 'it' : 'them'} to the h3 ingestor (Traffic map
							statistics)
						</label>
						<div class="choices">
							<button type="submit" name="mode" value="all">Everything (full history)</button>
							<button type="submit" name="mode" value="window"
								>Recent only (last {form.windowDays} days)</button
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
				? 'full history'
				: `the last ${form.windowDays} days`}{form.h3Applied ? ', h3 ingestor on' : ''}.
		</p>
	{/if}

	<section class="list">
		{#if data.connections.length === 0}
			<p class="empty">
				No connections yet. Add a Traccar server below to enable the loader and OIDC login.
			</p>
		{/if}
		{#each data.connections as c (c.serverId)}
			{@const st = statusOf(c)}
			<div class="row" class:err={st.level === 'err'}>
				<span class="dot {st.level}" title={st.label}></span>
				<div class="ident">
					<span class="slug">{c.serverId}</span>
					{#if c.name}<span class="name">{c.name}</span>{/if}
				</div>
				<div class="meta">
					<div class="roles">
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
						{st.label}{#if st.detail}
							· {st.detail}{/if}
					</div>
					{#if st.level === 'err'}
						<div class="remedy">
							Create a new token in Traccar → Preferences → Token, then paste it under Edit (“Get a
							token from Traccar” there has the link).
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
						use:enhance={() =>
							async ({ update }) => {
								await update();
								reset();
							}}
					>
						<input type="hidden" name="serverId" value={c.serverId} />
						<button type="submit" class="danger">Delete</button>
					</form>
				</div>
			</div>
		{/each}
	</section>

	{#if !showForm}
		<button type="button" class="add-server" on:click={addNew}>+ Add server</button>
	{:else}
		<section class="editor">
			<h2>{editing ? `Edit “${draft.serverId}”` : 'Add connection'}</h2>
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
					<span>Server hash</span>
					<input
						name="serverId"
						bind:value={draft.serverId}
						readonly={editing}
						autocomplete="off"
					/>
					{#if !editing}
						<small class="hint"
							>Generated automatically — the internal id for this connection. Edit only if you have
							a reason to.</small
						>
					{/if}
				</label>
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
					<legend>Data source (Traccar REST)</legend>
					<label>
						<span>API URL</span>
						<input
							name="apiUrl"
							bind:value={draft.apiUrl}
							placeholder="http://traccar_server:8082/api"
							autocomplete="off"
						/>
					</label>
					<label>
						<span>Internal base</span>
						<input
							name="internalBase"
							bind:value={draft.internalBase}
							placeholder="container-to-container host (optional)"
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
					<details class="guide">
						<summary>Get a token from Traccar</summary>
						<ol>
							<li>
								<label>
									<span>Traccar's address in your browser</span>
									<input
										bind:value={traccarAddress}
										placeholder={suggestedAddress || 'https://traccar.example'}
										autocomplete="off"
									/>
								</label>
								{#if tokenPage}
									<a href={tokenPage} target="_blank" rel="noopener noreferrer"
										>Open Traccar's token page</a
									>
								{/if}
							</li>
							<li>
								Log in there as the user KalaMaps reads as. An administrator sees every device.
							</li>
							<li>
								Under “Token”, set the expiration date, create the token and copy it. Traccar's
								default is one week.
							</li>
							<li>Paste it into “Service token” above and press “Test token”.</li>
						</ol>
					</details>
					<div class="token-test">
						<button type="submit" formaction="?/testToken" disabled={testing}
							>{testing ? 'Testing…' : 'Test token'}</button
						>
						{#if editing && !tokenValue}<small class="hint">Tests the stored token.</small>{/if}
					</div>
					{#if tokenTest}
						{@const left = daysLeft(tokenTest.expiresAt)}
						{#if tokenTest.ok}
							<p class="msg ok token-result">
								Traccar {tokenTest.version ?? ''} accepts the token. It reads as
								{tokenTest.user?.name || 'a user without a name'}{tokenTest.user?.administrator
									? ' (administrator)'
									: ''} and sees {tokenTest.devices} device{tokenTest.devices === 1 ? '' : 's'}.
								{#if tokenTest.expiresAt}
									Valid until {day(tokenTest.expiresAt)} ({left} day{left === 1 ? '' : 's'}).
								{:else}
									It carries no expiry date.
								{/if}
							</p>
							{#if left !== null && left <= TOKEN_WARN_DAYS}
								<p class="msg warn token-result">
									The token expires in {left} day{left === 1 ? '' : 's'}; loading and the live map
									stop then. Create one with a later date.
								</p>
							{/if}
							{#if tokenTest.user && !tokenTest.user.administrator}
								<p class="msg warn token-result">
									This user is no administrator: KalaMaps gets only the devices this user sees, and
									user sync needs an administrator or a manager.
								</p>
							{/if}
						{:else}
							<p class="msg err token-result">{tokenTest.error}</p>
						{/if}
					{/if}
					<label class="check">
						<input type="checkbox" name="enabled" bind:checked={draft.enabled} />
						<span>Enabled — the loader fetches positions from this server</span>
					</label>
				</fieldset>

				<fieldset>
					<legend>Identity provider (OIDC)</legend>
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
						<span>Enabled — show the OIDC login button</span>
					</label>
				</fieldset>

				<div class="formacts">
					<button type="submit" class="primary"
						>{editing ? 'Save changes' : 'Add connection'}</button
					>
					<button type="button" on:click={reset}>Cancel</button>
				</div>
			</form>
		</section>
	{/if}
</div>

<style>
	/* Width, centring and edge padding come from .settings-content (settings.css). */
	h1 {
		margin: 0 0 0.25rem;
	}
	.sub {
		margin: 0 0 1rem;
		opacity: 0.75;
		font-size: 0.9rem;
		line-height: 1.4;
	}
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
	.msg.warn {
		background: rgba(220, 170, 40, 0.15);
		color: #dc9;
	}
	.msg p {
		margin: 0;
	}
	.guide {
		margin: 0.2rem 0 0.6rem;
		font-size: 0.85rem;
	}
	.guide summary {
		cursor: pointer;
		opacity: 0.8;
	}
	.guide ol {
		margin: 0.5rem 0 0;
		padding-left: 1.4rem;
		line-height: 1.5;
		list-style: decimal;
	}
	.guide a {
		text-decoration: underline;
	}
	.guide li {
		margin: 0.35rem 0;
	}
	.guide label {
		margin: 0 0 0.3rem;
	}
	.token-test {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		margin: 0.4rem 0;
	}
	.token-result {
		margin: 0.4rem 0;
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
	.slug {
		font-family: monospace;
		font-weight: 600;
	}
	.name {
		font-size: 0.8rem;
		opacity: 0.7;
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
