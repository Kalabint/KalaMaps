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

	// Per-row "copied" flash, keyed by tokenHash.
	let copied: string | null = null;
	async function copy(s: Share) {
		if (!s.url) return;
		try {
			await navigator.clipboard.writeText(s.url);
			copied = s.tokenHash;
			setTimeout(() => (copied = copied === s.tokenHash ? null : copied), 1500);
		} catch {
			/* clipboard blocked — the link stays clickable/selectable anyway */
		}
	}
</script>

<svelte:head>
	<title>KalaMaps - Share-Links</title>
</svelte:head>

<div class="shares-page">
	<h1>Share-Links</h1>
	<p class="sub">
		Alle ausgestellten Freigabe-Links: ein schreibgeschützter, ablaufender Zugriff auf die Spur
		<em>eines</em> Geräts, begrenzt auf ein festes Zeitfenster. Der Link enthält das Token im Klartext
		– wer ihn hat, sieht die Spur bis zum Ablauf. Zum Sperren einen Link widerrufen.
	</p>

	{#if form && 'revokeError' in form && form.revokeError}
		<p class="form-error">{form.revokeError}</p>
	{/if}
	{#if form && 'revoked' in form && form.revoked}
		<p class="form-ok">Link widerrufen.</p>
	{/if}

	{#if data.shares.length === 0}
		<p class="empty">Noch keine Share-Links ausgestellt.</p>
	{:else}
		<div class="tscroll">
			<table>
				<thead>
					<tr>
						<th>Gerät</th>
						<th>Fenster</th>
						<th>Gültig bis</th>
						<th>Aufrufe</th>
						<th>Link</th>
						<th>Aktion</th>
					</tr>
				</thead>
				<tbody>
					{#each data.shares as s (s.tokenHash)}
						<tr class:expired-row={s.expired}>
							<td>
								{#if s.deviceName}
									<span class="dev-name">{s.deviceName}</span>
								{/if}
								<span class="dev-id">#{s.deviceId}</span>
							</td>
							<td class="nowrap">{windowLabel(s)}</td>
							<td>
								{fmt(s.expiresAt)}
								{#if s.expired}<span class="tag expired">abgelaufen</span>{/if}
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
									<button type="button" class="copy-btn" on:click={() => copy(s)}>
										{copied === s.tokenHash ? 'Kopiert' : 'Kopieren'}
									</button>
								{:else}
									<span class="nolink" title="Vor Einführung der Klartext-Speicherung ausgestellt"
										>– (kein Link)</span
									>
								{/if}
							</td>
							<td>
								<form
									method="POST"
									action="?/revoke"
									use:enhance
									on:submit={(e) => {
										if (
											!confirm(
												'Diesen Share-Link widerrufen? Er funktioniert danach sofort nicht mehr.'
											)
										) {
											e.preventDefault();
										}
									}}
								>
									<input type="hidden" name="tokenHash" value={s.tokenHash} />
									<button type="submit" class="danger">Widerrufen</button>
								</form>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</div>

<style>
	/* Same --km-* tokens as the rest of /settings (defined on .settings-layout). */
	.shares-page {
		max-width: 1000px;
		color: var(--km-text);
	}

	h1 {
		font-size: 1.5rem;
		margin: 0 0 0.5rem;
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

	.form-error {
		color: var(--km-danger);
		font-size: 0.875rem;
		margin: 0 0 1rem;
	}

	.form-ok {
		color: #8d8;
		font-size: 0.875rem;
		margin: 0 0 1rem;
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

	.expired-row td {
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

	.tag {
		display: inline-block;
		margin-left: 0.4rem;
		font-size: 0.7rem;
		padding: 0.1rem 0.45rem;
		border-radius: 999px;
	}

	.tag.expired {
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

	@media (max-width: 1023px) {
		.shares-page {
			padding: 12px 12px 24px;
			box-sizing: border-box;
		}
		button {
			min-height: 34px;
		}
	}
</style>
