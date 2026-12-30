<!-- The switches and password of a link that runs, each saved as it is set: the
     open page of a viewer follows (docs/design/sharing.md). -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import ShareShows from './ShareShows.svelte';
	import { loadOwnShares } from '$lib/share/open';
	import type { ShareChange, ShareSettings } from '$lib/shared/shareRequest';

	let { id, placeId }: { id: string; placeId: number | null } = $props();

	let link = $state<ShareSettings | null>(null);
	let password = $state('');
	let err = $state('');
	/** A refused save builds the switches anew: they show what the link still is. */
	let refused = $state(0);
	/** One save after the other, so that the last answer is the newest state. */
	let saving: Promise<void> = Promise.resolve();

	async function ask(init?: RequestInit): Promise<boolean> {
		try {
			const res = await fetch(`/api/shares/${id}`, { cache: 'no-store', ...init });
			const answer = await res.json().catch(() => null);
			if (!res.ok) throw new Error(answer?.message ?? `HTTP ${res.status}`);
			link = answer;
			return true;
		} catch (e) {
			err = e instanceof Error ? e.message : String(e);
			return false;
		}
	}

	onMount(() => void ask());

	function change(c: ShareChange): void {
		saving = saving.then(async () => {
			err = '';
			const saved = await ask({
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(c)
			});
			if (!saved) {
				refused++;
				return;
			}
			if (c.password !== undefined) {
				password = '';
				// The lists that mark a protected link.
				void loadOwnShares();
				void invalidateAll();
			}
		});
	}

	const setPassword = () => password && change({ password });
</script>

{#if link}
	{#key refused}
		<ShareShows
			name={link.name}
			placeNames={link.places}
			speed={link.speed}
			last={link.lastFix === null ? null : link.last}
			lastFix={link.lastFix}
			to={link.to}
			way={!link.live || link.maker === 'none' ? null : link.maker === 'me' ? 'choose' : 'off'}
			{placeId}
			placesLabel={link.maker === 'other' ? "Names of the maker's places" : undefined}
			{change}
		/>
	{/key}
	<div class="row">
		<input
			class="pw"
			type="text"
			bind:value={password}
			placeholder={link.protected ? 'New password' : 'Password (optional)'}
			aria-label={link.protected ? 'New password' : 'Password (optional)'}
			autocomplete="off"
			onkeydown={(e) => {
				// The sheet's form makes links: Enter here sets the password only.
				if (e.key !== 'Enter') return;
				e.preventDefault();
				setPassword();
			}}
		/>
		{#if password}
			<button type="button" onclick={setPassword}>Set</button>
		{:else if link.protected}
			<button type="button" onclick={() => change({ password: null })}>Remove password</button>
		{/if}
	</div>
{/if}
{#if err}<p class="err" role="alert">{err}</p>{/if}

<style>
	.row {
		display: flex;
		gap: 8px;
	}
	.pw,
	button {
		box-sizing: border-box;
		min-height: 44px;
		padding: 0 10px;
		background: var(--km-surface);
		border: 1px solid var(--km-border-strong);
		border-radius: 8px;
		color: var(--km-text);
		font: inherit;
	}
	.pw {
		flex: 1;
		min-width: 0;
		font-size: 16px;
	}
	button {
		flex: none;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}
	.err {
		margin: 0;
		font-size: 12px;
		color: var(--km-danger);
	}
</style>
