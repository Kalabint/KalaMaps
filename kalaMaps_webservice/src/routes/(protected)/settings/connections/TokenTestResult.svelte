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
</style>
