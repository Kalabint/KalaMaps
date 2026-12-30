<!-- The share links this account made: copy or change a working one, end it, remove an old one. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { endShare, loadOwnShares, openShare, ownShares } from '$lib/share/open';
	import { shareHref, shareTime } from '$lib/share/labels';
	import type { OwnShare } from '$lib/shared/shareRequest';

	let loaded = $state(false);
	let copied = $state('');
	let err = $state('');

	onMount(async () => {
		await loadOwnShares();
		loaded = true;
	});

	function status(s: OwnShare): string {
		if (s.over) return 'Over';
		if (s.live) return s.to === null ? 'Live until you end it' : `Live until ${shareTime(s.to)}`;
		return s.expiresAt === null ? 'No end' : `Works until ${shareTime(s.expiresAt)}`;
	}

	async function copy(s: OwnShare): Promise<void> {
		try {
			await navigator.clipboard.writeText(shareHref(s.url));
			copied = s.id;
		} catch {
			// Plain http has no clipboard: the link is there to select.
			window.prompt('Copy the link', shareHref(s.url));
		}
	}

	const edit = (s: OwnShare) =>
		openShare({
			serverId: s.serverId,
			deviceId: s.deviceId,
			name: s.deviceName ?? undefined,
			share: s,
			edit: true
		});

	async function end(s: OwnShare): Promise<void> {
		err = (await endShare(s.id)) ? '' : 'That did not work. Try again.';
	}
</script>

<svelte:head>
	<title>KalaMaps - Share links</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>Share links</h3>
	</div>
	<p class="ch-sub">The links you made. Ending one stops it at once.</p>
	{#if err}<p class="err" role="alert">{err}</p>{/if}
	{#if loaded && !$ownShares.length}
		<p class="none">Nothing shared. Use Share on a device's card or beside a drive.</p>
	{/if}
	<ul>
		{#each $ownShares as s (s.id)}
			<li class:over={s.over}>
				<div class="what">
					<b>{s.deviceName ?? `Device ${s.deviceId}`}</b>
					<span>{s.live ? 'Position' : 'Drive'} from {shareTime(s.from)}</span>
					<span>{status(s)}{s.protected ? ', with password' : ''}</span>
				</div>
				<div class="acts">
					{#if !s.over}
						<button type="button" aria-label="Copy link" title="Copy link" onclick={() => copy(s)}>
							<span class="material-icons">{copied === s.id ? 'check' : 'content_copy'}</span>
						</button>
						<button type="button" aria-label="Edit link" title="Edit link" onclick={() => edit(s)}>
							<span class="material-icons">edit</span>
						</button>
					{/if}
					<button type="button" class="end" onclick={() => void end(s)}>
						{s.over ? 'Remove' : 'End'}
					</button>
				</div>
			</li>
		{/each}
	</ul>
</div>

<style>
	ul {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 10px 12px;
		background: var(--km-surface-sunk);
		border: 1px solid var(--km-divider);
		border-radius: 8px;
	}
	.what {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		font-size: 13px;
		overflow-wrap: anywhere;
	}
	.what span {
		color: var(--km-text-muted);
	}
	li.over b {
		color: var(--km-text-muted);
	}
	.acts {
		display: flex;
		gap: 6px;
	}
	button {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 40px;
		min-height: 40px;
		padding: 0 10px;
		background: var(--km-surface-raised);
		border: 1px solid var(--km-border-strong);
		border-radius: 8px;
		color: var(--km-text);
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}
	button .material-icons {
		font-size: 18px;
	}
	.end {
		color: var(--km-danger);
	}
	.none {
		font-size: 13px;
		color: var(--km-text-muted);
	}
	.err {
		font-size: 13px;
		color: var(--km-danger);
	}
</style>
