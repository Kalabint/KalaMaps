<!--
  The guide to a Traccar connection: four steps from Traccar's address to a saved,
  tested service token. Started from "Connect Traccar" for a new connection, or
  from "Renew token" on an existing one (then its other fields are kept as they
  are). Every step posts to an action of this page; nothing is saved before the
  last one.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import type { TokenTest, TraccarProbe } from '$lib/server/traccarToken';
	import type { PageData } from './$types';
	import TokenTestResult from './TokenTestResult.svelte';
	import { stripApi } from './tokenExpiry';
	import { lostSubmit } from '$lib/utils/forms';

	type ConnView = PageData['connections'][number];

	let {
		connection = null,
		newServerId,
		onclose
	}: {
		/** The connection whose token is renewed; null = a new connection. */
		connection?: ConnView | null;
		/** The server hash a new connection is saved under. */
		newServerId: string;
		onclose: () => void;
	} = $props();

	// The guide is created anew for every start (the page keys it), so the connection
	// it starts with is the one it ends with.
	const conn = untrack(() => connection);
	const renew = conn !== null;
	const STEPS = ['Address', 'Create the token', 'Test the token', renew ? 'Save' : 'Save and sync'];

	let step = $state(1);
	let busy = $state(false);

	// Step 1. The address Traccar is opened at in a browser; the token page is linked
	// under it. KalaMaps' own server may reach Traccar at another one (a container name).
	let address = $state(conn ? stripApi(conn.oidcIssuer || conn.apiUrl || '') : '');
	let serverAddress = $state('');
	let probe = $state<TraccarProbe | null>(null);
	/** What the check asks about: a renewal checks the API URL the connection already has. */
	let asked = $derived(renew ? stripApi(conn?.apiUrl ?? '') : stripApi(serverAddress || address));
	let tokenPage = $derived(
		/^https?:\/\//i.test(address.trim()) ? `${stripApi(address)}/settings/preferences` : null
	);

	// Step 3.
	let token = $state('');
	let test = $state<TokenTest | null>(null);

	// Step 4.
	let name = $state(conn?.name ?? 'Traccar');
	let enabled = $state(conn?.enabled ?? true);
	let saved = $state(false);

	const serverId = conn?.serverId ?? untrack(() => newServerId);
	let apiUrl = $derived(renew ? (conn?.apiUrl ?? '') : probe?.ok ? `${probe.base}/api` : '');

	/** A form whose answer stays in the guide: the page is not reloaded. */
	const inGuide =
		(take: (data: Record<string, unknown> | undefined) => void): SubmitFunction =>
		() => {
			busy = true;
			return async ({ result }) => {
				busy = false;
				take(result.type === 'success' ? (result.data as Record<string, unknown>) : undefined);
			};
		};
	const onCheck = inGuide((data) => {
		probe = (data?.traccarCheck as TraccarProbe) ?? {
			ok: false,
			base: asked,
			error: 'The check could not be run.'
		};
	});
	const onTest = inGuide((data) => {
		test = (data?.tokenTest as TokenTest) ?? {
			ok: false,
			error: 'The test could not be run.',
			expiresAt: null
		};
	});
	const onSave: SubmitFunction = () => {
		busy = true;
		return async ({ result, update }) => {
			busy = false;
			if (lostSubmit(result)) return;
			await update({ reset: false });
			if (result.type === 'success') saved = true;
		};
	};
	const onSync: SubmitFunction = () => {
		busy = true;
		return async ({ result, update }) => {
			busy = false;
			if (lostSubmit(result)) return;
			await update();
			onclose();
		};
	};
</script>

<section class="card guide" aria-label="Connect a Traccar server">
	<header class="card-head">
		<h2>
			{renew ? `Renew the token of “${conn?.name || serverId}”` : 'Connect a Traccar server'}
		</h2>
		<button type="button" class="card-x" onclick={onclose} aria-label="Close the guide">✕</button>
	</header>
	<ol class="steps">
		{#each STEPS as label, i (label)}
			<li class:now={step === i + 1} class:done={step > i + 1}>
				<span class="n">{i + 1}</span>{label}
			</li>
		{/each}
	</ol>

	{#if step === 1}
		<form method="POST" action="?/checkTraccar" use:enhance={onCheck}>
			<label class="fld">
				<span>Traccar's address, as you open it in your browser</span>
				<input
					bind:value={address}
					oninput={() => (probe = null)}
					placeholder="https://traccar.example"
					autocomplete="off"
				/>
			</label>
			{#if !renew && (serverAddress || (probe && !probe.ok))}
				<label class="fld">
					<span>
						Address KalaMaps' server reaches Traccar at, if it differs (with Docker, the container
						name)
					</span>
					<input
						bind:value={serverAddress}
						oninput={() => (probe = null)}
						placeholder="http://traccar_server:8082"
						autocomplete="off"
					/>
				</label>
			{/if}
			<input type="hidden" name="address" value={asked} />
			{#if probe?.ok}
				<p class="msg ok">Traccar {probe.version ?? ''} answers at {probe.base}.</p>
			{:else if probe}
				<p class="msg err">
					{probe.error}
					{#if renew}Correct the API URL under Edit.{/if}
				</p>
			{/if}
			<div class="acts">
				{#if probe?.ok}
					<button type="button" class="btn btn-accent" onclick={() => (step = 2)}>Next</button>
				{:else}
					<button type="submit" class="btn btn-accent" disabled={busy || !asked}
						>{busy ? 'Checking…' : 'Check'}</button
					>
				{/if}
			</div>
		</form>
	{:else if step === 2}
		<ol class="todo">
			<li>
				{#if tokenPage}
					<a class="open" href={tokenPage} target="_blank" rel="noopener noreferrer"
						>Open Traccar's token page ↗</a
					>
				{:else}
					Open Traccar → Settings → Preferences.
				{/if}
			</li>
			<li>Log in as an administrator: an administrator sees every device.</li>
			<li>
				Under “Token”, set the expiration date. The connection runs until that date; Traccar's
				default is one week.
			</li>
			<li>Create the token and copy it.</li>
		</ol>
		<div class="acts">
			<button type="button" class="btn btn-ghost" onclick={() => (step = 1)}>Back</button>
			<button type="button" class="btn btn-accent" onclick={() => (step = 3)}
				>I have the token</button
			>
		</div>
	{:else if step === 3}
		<form method="POST" action="?/testToken" use:enhance={onTest}>
			<input type="hidden" name="apiUrl" value={apiUrl} />
			<label class="fld">
				<span>Paste the token</span>
				<input
					name="serviceToken"
					type="password"
					bind:value={token}
					oninput={() => (test = null)}
					autocomplete="new-password"
				/>
			</label>
			{#if test}<TokenTestResult {test} />{/if}
			<div class="acts">
				<button type="button" class="btn btn-ghost" onclick={() => (step = 2)}>Back</button>
				{#if test?.ok}
					<button type="button" class="btn btn-accent" onclick={() => (step = 4)}>Next</button>
				{:else}
					<button type="submit" class="btn btn-accent" disabled={busy || !token.trim()}
						>{busy ? 'Testing…' : 'Test'}</button
					>
				{/if}
			</div>
		</form>
	{:else if !saved}
		<form method="POST" action="?/save" use:enhance={onSave}>
			<input type="hidden" name="serverId" value={serverId} />
			<input type="hidden" name="apiUrl" value={apiUrl} />
			<input type="hidden" name="serviceToken" value={token} />
			<!-- A renewal keeps the connection's other fields: the save action writes every one it is sent. -->
			<input type="hidden" name="internalBase" value={conn?.internalBase ?? ''} />
			<input type="hidden" name="oidcIssuer" value={conn?.oidcIssuer ?? ''} />
			<input type="hidden" name="oidcClientId" value={conn?.oidcClientId ?? ''} />
			<input type="hidden" name="oidcRedirectUri" value={conn?.oidcRedirectUri ?? ''} />
			{#if conn?.oidcEnabled}<input type="hidden" name="oidcEnabled" value="on" />{/if}
			{#if renew}
				<input type="hidden" name="name" value={name} />
				{#if enabled}<input type="hidden" name="enabled" value="on" />{/if}
				<p>The new token replaces the stored one. Everything else on this connection stays.</p>
			{:else}
				<label class="fld">
					<span>Name</span>
					<input name="name" bind:value={name} autocomplete="off" />
				</label>
				<label class="switch">
					<span class="toggle sm">
						<input type="checkbox" name="enabled" bind:checked={enabled} />
						<span class="track"></span><span class="thumb"></span>
					</span>
					Load positions from this server
				</label>
			{/if}
			<div class="acts">
				<button type="button" class="btn btn-ghost" onclick={() => (step = 3)}>Back</button>
				<button type="submit" class="btn btn-accent" disabled={busy}
					>{busy ? 'Saving…' : renew ? 'Save the token' : 'Save the connection'}</button
				>
			</div>
		</form>
	{:else if renew}
		<p class="msg ok">The token is saved.</p>
		<div class="acts">
			<button type="button" class="btn btn-accent" onclick={onclose}>Done</button>
		</div>
	{:else}
		<p class="msg ok">The connection is saved.</p>
		<form method="POST" action="?/sync" use:enhance={onSync}>
			<input type="hidden" name="serverId" value={serverId} />
			<p>Sync fetches the devices and users from Traccar. New devices arrive switched off.</p>
			<div class="acts">
				<button type="button" class="btn btn-ghost" onclick={onclose}>Later</button>
				<button type="submit" class="btn btn-accent" disabled={busy}
					>{busy ? 'Syncing…' : 'Sync devices and users'}</button
				>
			</div>
		</form>
	{/if}
</section>

<style>
	/* The card, fields, buttons and messages: connections.css. */
	.steps {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 1.2rem;
		margin: 0 0 16px;
		padding: 0 0 12px;
		list-style: none;
		font-size: 0.8125rem;
		border-bottom: 1px solid var(--km-divider-soft);
	}
	.steps li {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		color: var(--km-text-muted);
	}
	.steps li.now,
	.steps li.done {
		color: var(--km-text-strong);
	}
	.steps .n {
		display: inline-grid;
		place-items: center;
		width: 1.45rem;
		height: 1.45rem;
		border-radius: 50%;
		border: 1px solid var(--km-border-strong);
		font-size: 0.75rem;
		font-family: ui-monospace, Menlo, monospace;
	}
	.steps li.now .n {
		background: var(--km-accent);
		border-color: transparent;
		color: var(--km-on-accent);
	}
	.steps li.done .n {
		background: var(--km-wash-green-30);
		border-color: transparent;
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.todo {
		margin: 0;
		padding-left: 1.4rem;
		list-style: decimal;
		line-height: 1.5;
		font-size: 0.875rem;
	}
	.todo li {
		margin: 0.45rem 0;
	}
	a.open {
		display: inline-block;
		padding: 0.35rem 0.8rem;
		border-radius: var(--km-r-sm);
		border: 1px solid var(--km-border);
		color: inherit;
		text-decoration: none;
	}
	a.open:hover {
		border-color: var(--km-accent);
		color: var(--km-text-strong);
	}
	p {
		margin: 0;
		font-size: 0.875rem;
		line-height: 1.5;
	}
	.acts {
		margin-top: 4px;
	}
</style>
