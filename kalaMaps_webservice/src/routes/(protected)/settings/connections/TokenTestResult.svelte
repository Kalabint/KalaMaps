<!--
  What "Test token" found: the accepted token's reach and expiry with its
  warnings, or the reason Traccar gave none.
-->
<script lang="ts">
	import type { TokenTest } from '$lib/server/traccarToken';
	import { TOKEN_WARN_DAYS, day, daysLeft } from './tokenExpiry';

	let { test }: { test: TokenTest } = $props();
	let left = $derived(daysLeft(test.expiresAt));
</script>

{#if test.ok}
	<p class="msg ok token-result">
		Traccar {test.version ?? ''} accepts the token. It reads as
		{test.user?.name || 'a user without a name'}{test.user?.administrator ? ' (administrator)' : ''}
		and sees {test.devices} device{test.devices === 1 ? '' : 's'}.
		{#if test.expiresAt}
			Valid until {day(test.expiresAt)} ({left} day{left === 1 ? '' : 's'}).
		{:else}
			It carries no expiry date.
		{/if}
	</p>
	{#if left !== null && left <= TOKEN_WARN_DAYS}
		<p class="msg warn token-result">
			The token expires in {left} day{left === 1 ? '' : 's'}; loading and the live map stop then.
			Create one with a later date.
		</p>
	{/if}
	{#if test.user && !test.user.administrator}
		<p class="msg warn token-result">
			This user is no administrator: KalaMaps gets only the devices this user sees, and user sync
			needs an administrator or a manager.
		</p>
	{/if}
{:else}
	<p class="msg err token-result">{test.error}</p>
{/if}

<style>
	.msg {
		padding: 0.5rem 0.75rem;
		border-radius: 6px;
		margin: 0.4rem 0;
		font-size: 0.9rem;
	}
	.msg.err {
		background: var(--km-wash-bad);
		color: var(--km-danger-soft-vivid);
	}
	.msg.ok {
		background: var(--km-wash-good);
		color: var(--km-ok-pale);
	}
	.msg.warn {
		background: var(--km-wash-caution);
		color: var(--km-warn-pale);
	}
</style>
