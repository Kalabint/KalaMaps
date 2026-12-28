<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { askConfirm } from '$lib/confirm/store';
	import { apiFetch } from '$lib/utils/settingsPage';

	export let data;

	type Key = (typeof data.keys)[number];

	const LIFETIMES = [
		{ value: '30d', label: '30 days' },
		{ value: '90d', label: '90 days' },
		{ value: '1y', label: 'A year' },
		{ value: 'never', label: 'No end' }
	];

	const date = new Intl.DateTimeFormat('en-GB', {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric'
	});
	const dateTime = new Intl.DateTimeFormat('en-GB', {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});
	const expired = (k: Key) => k.expiresAt !== null && new Date(k.expiresAt) <= new Date();

	let name = '';
	let expires = '90d';
	let busy = false;
	let errorMsg = '';

	/** The key just made: held only here, gone on leaving the page. */
	let made: { id: number; key: string } | null = null;
	let copied = false;
	let keyInput: HTMLInputElement;

	async function add() {
		busy = true;
		errorMsg = '';
		try {
			const res = await fetch('/api/user/keys', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name, expires })
			});
			const body = await res.json().catch(() => null);
			if (!res.ok || !body?.key) {
				errorMsg = body?.message ?? 'Could not make the key.';
				return;
			}
			made = { id: body.info.id, key: body.key };
			copied = false;
			name = '';
			await invalidateAll();
		} catch {
			errorMsg = 'Could not reach the server.';
		} finally {
			busy = false;
		}
	}

	async function copy() {
		if (!made) return;
		try {
			await navigator.clipboard.writeText(made.key);
			copied = true;
		} catch {
			// No clipboard API on plain http: copy the selected field the older way.
			keyInput.select();
			copied = document.execCommand('copy');
		}
	}

	async function remove(k: Key) {
		const yes = await askConfirm({
			title: 'Delete key',
			body: `"${k.name}" stops working at once. Programs that use it lose access.`,
			confirm: 'Delete',
			danger: true
		});
		if (!yes) return;
		try {
			const r = await apiFetch('DELETE', `/api/user/keys/${k.id}`);
			errorMsg = r.message;
			if (r.ok && made?.id === k.id) made = null;
		} catch {
			errorMsg = 'Could not reach the server.';
		}
	}

	$: mcpUrl = `${data.server}/api/mcp`;
	$: curl = `curl -H "Authorization: Bearer $KALAMAPS_KEY" ${data.server}/api/devices`;
	$: claude = `claude mcp add --transport http kalamaps ${mcpUrl} --header "Authorization: Bearer $KALAMAPS_KEY"`;
</script>

<svelte:head>
	<title>KalaMaps - Access keys</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>Access keys</h3>
	</div>
	<p class="ch-sub">
		A key lets a program or an AI assistant read what you can see. It cannot change anything.
	</p>

	{#if errorMsg}
		<div class="notice warn" role="alert">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Your keys</h4>
				<span class="src">km_api_keys</span>
			</div>
		</div>

		{#each data.keys as k (k.id)}
			<div class="set-row">
				<div class="set-info">
					<div class="keyline">
						<span class="kkey">{k.name}</span>
						<span class="desc">ends in <code>{k.hint}</code></span>
					</div>
					<div class="desc">
						Created {date.format(new Date(k.createdAt))} · {k.lastUsedAt
							? `last used ${dateTime.format(new Date(k.lastUsedAt))}`
							: 'never used'} ·
						{#if expired(k)}
							<span class="gone">expired {date.format(new Date(k.expiresAt ?? ''))}</span>
						{:else}
							{k.expiresAt ? `expires ${date.format(new Date(k.expiresAt))}` : 'no end'}
						{/if}
					</div>
				</div>
				<div class="set-ctl">
					<button type="button" class="btn btn-danger-ghost" on:click={() => remove(k)}>
						Delete
					</button>
				</div>
			</div>
		{:else}
			<p class="ch-sub">No keys yet.</p>
		{/each}
	</div>

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>New key</h4>
			</div>
		</div>

		{#if made}
			<div class="made" role="status">
				<div class="made-note">Copy the key now. It will not be shown again.</div>
				<div class="made-line">
					<input
						bind:this={keyInput}
						class="field mono"
						aria-label="New key"
						readonly
						value={made.key}
						on:focus={(e) => e.currentTarget.select()}
					/>
					<button type="button" class="btn btn-accent" on:click={copy}>
						{copied ? 'Copied' : 'Copy'}
					</button>
				</div>
			</div>
		{/if}

		<form class="new" on:submit|preventDefault={add}>
			<input
				class="field"
				placeholder="Name, for example the program"
				aria-label="Key name"
				maxlength="60"
				required
				bind:value={name}
			/>
			<select class="km-select" aria-label="Valid for" bind:value={expires}>
				{#each LIFETIMES as l (l.value)}
					<option value={l.value}>{l.label}</option>
				{/each}
			</select>
			<button class="btn btn-run" type="submit" disabled={busy}>Add key</button>
		</form>
	</div>

	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>How to use</h4>
			</div>
		</div>
		<p class="how">MCP server, for AI assistants:</p>
		<pre>{mcpUrl}</pre>
		<p class="how">Claude Code, with the key in <code>KALAMAPS_KEY</code>:</p>
		<pre>{claude}</pre>
		<p class="how">Plain HTTP:</p>
		<pre>{curl}</pre>
		<p class="how">
			<a href="/api/openapi.json" target="_blank" rel="noopener">API description (OpenAPI)</a>
		</p>
	</div>
</div>

<style>
	.new,
	.made-line {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
	}

	.field {
		flex: 1 1 200px;
		min-width: 0;
		box-sizing: border-box;
		background: var(--km-surface-sunk);
		color: var(--km-text-strong);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		padding: 9px 10px;
		/* 16px keeps iOS from zooming into the field */
		font-size: 16px;
	}

	.field:focus {
		border-color: var(--km-accent);
		outline: none;
	}

	.made {
		background: var(--km-surface);
		border: 1px solid var(--km-accent);
		border-radius: var(--km-r-sm);
		padding: 12px 14px;
		margin-bottom: 12px;
	}

	.made-note {
		font-size: 13px;
		color: var(--km-text-strong);
		margin-bottom: 8px;
	}

	.how {
		font-size: 12px;
		color: var(--km-text-muted);
		margin: 10px 0 4px;
	}

	.how a {
		color: var(--km-accent);
	}

	pre {
		margin: 0;
		padding: 9px 10px;
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		color: var(--km-text-strong);
		font-size: 12px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		user-select: all;
	}

	.gone {
		color: var(--km-warn-text);
	}

	.keyline .kkey {
		overflow-wrap: anywhere;
	}
</style>
