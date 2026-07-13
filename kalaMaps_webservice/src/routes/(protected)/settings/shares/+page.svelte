<script lang="ts">
	import type { ActionData, PageData } from './$types';
	import { enhance } from '$app/forms';

	export let data: PageData;
	export let form: ActionData;

	type Share = PageData['shares'][number];

	// German-locale date/time; the row values are ISO strings from the server load.
	const dt = new Intl.DateTimeFormat('de-DE', {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});
	function fmt(iso: string | null): string {
		if (!iso) return '–';
		const d = new Date(iso);
		return isNaN(d.getTime()) ? '–' : dt.format(d);
	}

	function windowLabel(s: Share): string {
		return `${fmt(s.viewFrom)} – ${s.viewTo ? fmt(s.viewTo) : 'live'}`;
	}

	// The just-created link (null unless the last create action succeeded).
	$: created = form && 'created' in form && form.created ? form : null;

	// Validity mode of the create form: '' = unbegrenzt, a number = preset ttl (s),
	// 'date' = a specific expiry date (reveals the datetime field).
	let validity = '604800';

	// Per-item "copied" flash, keyed by tokenHash (or 'new' for the fresh link).
	let copied: string | null = null;
	async function copyText(text: string | null | undefined, key: string) {
		if (!text) return;
		try {
			await navigator.clipboard.writeText(text);
			copied = key;
			setTimeout(() => (copied = copied === key ? null : copied), 1500);
		} catch {
			/* clipboard blocked — the link stays clickable/selectable anyway */
		}
	}
</script>

<svelte:head>
	<title>KalaMaps - Share-Links</title>
</svelte:head>

<div class="settings-content shares-page">
	<h1>Share-Links</h1>
	<p class="sub">
		Alle ausgestellten Freigabe-Links: ein schreibgeschützter Zugriff auf die Spur <em>eines</em>
		Geräts, begrenzt auf ein festes Zeitfenster. Der Link enthält das Token im Klartext – wer ihn hat,
		sieht die Spur (bis zum Ablauf, falls gesetzt). Ein widerrufener Link lässt sich reaktivieren.
	</p>

	<section class="create-section">
		<h2>Neuen Link erstellen</h2>

		{#if created}
			<div class="created-box">
				<span class="created-label">
					Link erstellt – {created.createdExpiresAt
						? `gültig bis ${fmt(created.createdExpiresAt)}`
						: 'unbegrenzt gültig'}:
				</span>
				<a href={created.createdUrl} target="_blank" rel="noopener noreferrer" class="share-url"
					>{created.createdUrl}</a
				>
				<button
					type="button"
					class="copy-btn"
					on:click={() => copyText(created?.createdUrl, 'new')}
				>
					{copied === 'new' ? 'Kopiert' : 'Kopieren'}
				</button>
			</div>
		{/if}

		<form method="POST" action="?/create" use:enhance>
			<div class="field-row">
				<label class="fld">
					<span>Gerät</span>
					<select name="deviceId" required>
						<option value="" disabled selected>– Gerät wählen –</option>
						{#each data.devices as d (d.id)}
							<option value={d.id}>{d.name} (#{d.id})</option>
						{/each}
					</select>
				</label>
				<label class="fld">
					<span>Von</span>
					<input name="viewFrom" type="datetime-local" required />
				</label>
				<label class="fld">
					<span>Bis <em>(leer = live)</em></span>
					<input name="viewTo" type="datetime-local" />
				</label>
				<label class="fld">
					<span>Gültigkeit</span>
					<select name="ttlSeconds" bind:value={validity}>
						<option value="">unbegrenzt</option>
						<option value="86400">1 Tag</option>
						<option value="604800">7 Tage (Standard)</option>
						<option value="2592000">30 Tage</option>
						<option value="7776000">90 Tage</option>
						<option value="31536000">365 Tage</option>
						<option value="date">bestimmtes Datum…</option>
					</select>
				</label>
				{#if validity === 'date'}
					<label class="fld">
						<span>Ablaufdatum</span>
						<input name="expiresAt" type="datetime-local" required />
					</label>
				{/if}
				<button type="submit" class="create-btn">Erstellen</button>
			</div>
			{#if form && 'createError' in form && form.createError}
				<p class="form-error">{form.createError}</p>
			{/if}
			{#if data.devices.length === 0}
				<p class="hint">Noch keine Geräte bekannt – sie werden beim OIDC-Login importiert.</p>
			{/if}
		</form>
	</section>

	{#if form && 'revokeError' in form && form.revokeError}
		<p class="form-error">{form.revokeError}</p>
	{/if}
	{#if form && 'revoked' in form && form.revoked}
		<p class="form-ok">Link widerrufen.</p>
	{/if}
	{#if form && 'reactivated' in form && form.reactivated}
		<p class="form-ok">Link reaktiviert.</p>
	{/if}

	{#if data.shares.length === 0}
		<p class="empty">Noch keine Share-Links ausgestellt.</p>
	{:else}
		<div class="tscroll km-scroll">
			<table>
				<thead>
					<tr>
						<th>Gerät</th>
						<th>Fenster</th>
						<th>Gültig bis</th>
						<th>Status</th>
						<th>Aufrufe</th>
						<th>Link</th>
						<th>Aktion</th>
					</tr>
				</thead>
				<tbody>
					{#each data.shares as s (s.tokenHash)}
						<tr class:expired-row={s.expired && !s.revoked} class:revoked-row={s.revoked}>
							<td>
								{#if s.deviceName}
									<span class="dev-name">{s.deviceName}</span>
								{/if}
								<span class="dev-id">#{s.deviceId}</span>
							</td>
							<td class="nowrap">{windowLabel(s)}</td>
							<td>
								{#if s.expiresAt}
									{fmt(s.expiresAt)}
									{#if s.expired}<span class="tag expired">abgelaufen</span>{/if}
								{:else}
									<span class="eternal">unbegrenzt</span>
								{/if}
								<form method="POST" action="?/setValidity" use:enhance class="validity-edit">
									<input type="hidden" name="tokenHash" value={s.tokenHash} />
									<select name="ttlSeconds" aria-label="Gültigkeit ändern">
										<option value="">unbegrenzt</option>
										<option value="86400">1 Tag</option>
										<option value="604800">7 Tage</option>
										<option value="2592000">30 Tage</option>
										<option value="7776000">90 Tage</option>
										<option value="31536000">365 Tage</option>
									</select>
									<button type="submit" class="setvalidity">setzen</button>
								</form>
							</td>
							<td>
								{#if s.revoked}
									<span class="tag revoked">widerrufen</span>
								{:else}
									<span class="tag active">aktiv</span>
								{/if}
							</td>
							<td>
								<span class="count">{s.visitCount}</span>
								{#if s.lastVisitAt}
									<span class="last">zuletzt {fmt(s.lastVisitAt)}</span>
								{/if}
							</td>
							<td class="linkcell">
								{#if s.url}
									<a href={s.url} target="_blank" rel="noopener noreferrer" class="share-url"
										>{s.url}</a
									>
									<button
										type="button"
										class="copy-btn"
										on:click={() => copyText(s.url, s.tokenHash)}
									>
										{copied === s.tokenHash ? 'Kopiert' : 'Kopieren'}
									</button>
								{:else}
									<span class="nolink" title="Vor Einführung der Klartext-Speicherung ausgestellt"
										>– (kein Link)</span
									>
								{/if}
							</td>
							<td>
								{#if s.revoked}
									<form method="POST" action="?/reactivate" use:enhance>
										<input type="hidden" name="tokenHash" value={s.tokenHash} />
										<button type="submit" class="reactivate">Reaktivieren</button>
									</form>
								{:else}
									<form
										method="POST"
										action="?/revoke"
										use:enhance
										on:submit={(e) => {
											if (
												!confirm(
													'Diesen Share-Link widerrufen? Er funktioniert danach sofort nicht mehr (lässt sich aber reaktivieren).'
												)
											) {
												e.preventDefault();
											}
										}}
									>
										<input type="hidden" name="tokenHash" value={s.tokenHash} />
										<button type="submit" class="danger">Widerrufen</button>
									</form>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</div>

<style>
	/* Same --km-* tokens as the rest of /settings (defined on .settings-layout).
	   Width, centring and edge padding come from .settings-content (settings.css). */
	.shares-page {
		color: var(--km-text);
	}

	h1 {
		font-size: 1.5rem;
		margin: 0 0 0.5rem;
		color: var(--km-text-strong);
	}

	h2 {
		font-size: 1.125rem;
		margin: 0 0 0.75rem;
		color: var(--km-text-strong);
	}

	.sub {
		margin: 0 0 1.5rem;
		max-width: 60ch;
		color: var(--km-text-dim);
		font-size: 0.875rem;
		line-height: 1.5;
	}

	.empty {
		color: var(--km-text-dim);
		font-style: italic;
	}

	/* ===== Create form ===== */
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
		gap: 0.75rem;
		align-items: flex-end;
	}

	.fld {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: 0.8125rem;
		color: var(--km-text-dim);
	}

	.fld > span em {
		color: var(--km-text-muted);
		font-style: normal;
		font-size: 0.75rem;
	}

	.fld select,
	.fld input {
		padding: 0.5rem;
		border: 1px solid var(--km-border);
		border-radius: 0.25rem;
		font-size: 0.875rem;
		color: var(--km-text-strong);
		background: var(--km-surface-sunk);
		/* dark native pickers (datetime-local calendar + its indicator icon) */
		color-scheme: dark;
	}

	.fld select:focus,
	.fld input:focus {
		border-color: var(--km-accent);
		outline: none;
	}

	.create-btn {
		padding: 0.5rem 1rem;
		background: var(--km-accent);
		color: #fff;
		border: 1px solid transparent;
		border-radius: 0.25rem;
		font-size: 0.875rem;
		cursor: pointer;
	}

	.create-btn:hover {
		background: #2f6dc4;
	}

	.created-box {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		margin-bottom: 1rem;
		padding: 0.6rem 0.75rem;
		background: rgba(76, 175, 80, 0.1);
		border: 1px solid rgba(76, 175, 80, 0.35);
		border-radius: 0.25rem;
	}

	.created-label {
		font-size: 0.8125rem;
		color: #8d8;
	}

	.hint {
		font-size: 0.8125rem;
		color: var(--km-text-dim);
		margin: 0.5rem 0 0;
	}

	/* ===== Messages ===== */
	.form-error {
		color: var(--km-danger);
		font-size: 0.875rem;
		margin: 0.5rem 0 1rem;
	}

	.form-ok {
		color: #8d8;
		font-size: 0.875rem;
		margin: 0 0 1rem;
	}

	/* ===== Table ===== */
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
		vertical-align: top;
	}

	th {
		color: var(--km-text-muted);
		font-weight: 500;
		background: var(--km-surface-sunk);
		white-space: nowrap;
	}

	td {
		color: var(--km-text-strong);
	}

	.nowrap {
		white-space: nowrap;
	}

	.expired-row td,
	.revoked-row td {
		color: var(--km-text-dim);
	}

	.dev-name {
		display: block;
		color: var(--km-text-strong);
	}

	.dev-id {
		font-family: ui-monospace, Menlo, monospace;
		font-size: 0.78rem;
		color: var(--km-text-dim);
	}

	.eternal {
		color: var(--km-text-muted);
	}

	.validity-edit {
		display: flex;
		gap: 0.3rem;
		align-items: center;
		margin-top: 0.35rem;
	}
	.validity-edit select {
		font-size: 0.72rem;
		padding: 0.1rem 0.25rem;
		/* Dark native option popup — without this the options render white-on-white
		   (only the hovered one shows), same fix the create-form select uses. */
		color-scheme: dark;
	}
	button.setvalidity {
		font-size: 0.72rem;
		padding: 0.12rem 0.5rem;
		border: 1px solid var(--km-border, rgba(128, 128, 128, 0.4));
		border-radius: 6px;
		background: transparent;
		color: inherit;
		cursor: pointer;
	}
	button.setvalidity:hover {
		background: rgba(128, 128, 128, 0.15);
	}

	.tag {
		display: inline-block;
		font-size: 0.7rem;
		padding: 0.1rem 0.45rem;
		border-radius: 999px;
		white-space: nowrap;
	}

	.tag.expired {
		margin-left: 0.4rem;
		color: var(--km-danger);
		background: rgba(255, 107, 107, 0.14);
	}

	.tag.active {
		color: #7ed492;
		background: rgba(76, 175, 80, 0.15);
	}

	.tag.revoked {
		color: var(--km-danger);
		background: rgba(255, 107, 107, 0.14);
	}

	.count {
		font-variant-numeric: tabular-nums;
	}

	.last {
		display: block;
		font-size: 0.75rem;
		color: var(--km-text-dim);
	}

	.linkcell {
		max-width: 340px;
	}

	.share-url {
		display: inline-block;
		max-width: 260px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		vertical-align: bottom;
		color: var(--km-accent);
		font-family: ui-monospace, Menlo, monospace;
		font-size: 0.78rem;
	}

	.share-url:hover {
		text-decoration: underline;
	}

	.nolink {
		color: var(--km-text-dim);
		font-size: 0.8rem;
	}

	button {
		padding: 0.35rem 0.7rem;
		border-radius: 0.25rem;
		border: 1px solid var(--km-border);
		background: transparent;
		color: inherit;
		font-size: 0.8125rem;
		cursor: pointer;
	}

	.copy-btn {
		margin-left: 0.4rem;
		padding: 0.2rem 0.5rem;
		font-size: 0.75rem;
	}

	.copy-btn:hover {
		border-color: var(--km-accent);
		color: var(--km-text-strong);
	}

	button.danger {
		border-color: rgba(255, 107, 107, 0.4);
		color: #e08a8a;
		white-space: nowrap;
	}

	button.danger:hover {
		background: rgba(255, 107, 107, 0.12);
		color: var(--km-danger);
	}

	button.reactivate {
		border-color: rgba(76, 175, 80, 0.4);
		color: #7ed492;
		white-space: nowrap;
	}

	button.reactivate:hover {
		background: rgba(76, 175, 80, 0.12);
		color: #8fe0a3;
	}

	@media (max-width: 1023px) {
		.fld {
			flex: 1 1 100%;
			min-width: 0;
		}
		.fld select,
		.fld input {
			width: 100%;
			box-sizing: border-box;
		}
		button {
			min-height: 34px;
		}
	}
</style>
