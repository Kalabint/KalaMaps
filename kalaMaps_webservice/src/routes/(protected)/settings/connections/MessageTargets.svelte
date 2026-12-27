<!--
  Where messages go: webhooks and ntfy topics. Only an administrator enters addresses,
  since the server posts to whatever is entered here; users pick a target by name.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import type { AdminTarget, TargetKind } from '$lib/utils/messages';

	type Draft = {
		id: number | null;
		name: string;
		kind: TargetKind;
		url: string;
		token: string;
		hasToken: boolean;
		clearToken: boolean;
	};

	let targets: AdminTarget[] | null = null;
	let draft: Draft | null = null;
	let busy = false;
	let error = '';
	/** The row whose Delete was tapped once. */
	let sure: number | null = null;
	let tested: { id: number; ok: boolean; text: string } | null = null;

	async function call(method: string, path = '', body?: object): Promise<Response> {
		const res = await fetch(`/api/messages/targets${path}`, {
			method,
			headers: body && { 'content-type': 'application/json' },
			body: body && JSON.stringify(body)
		});
		if (!res.ok) {
			const e = await res.json().catch(() => null);
			throw new Error(e?.message ?? `HTTP ${res.status}`);
		}
		return res;
	}

	async function load(): Promise<void> {
		targets = (await (await call('GET')).json()).targets;
	}

	async function act(what: () => Promise<void>): Promise<void> {
		busy = true;
		error = '';
		try {
			await what();
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
		busy = false;
	}

	onMount(() => void act(load));

	function edit(t: AdminTarget | null): void {
		error = '';
		draft = {
			id: t?.id ?? null,
			name: t?.name ?? '',
			kind: t?.kind ?? 'ntfy',
			url: t?.url ?? '',
			token: '',
			hasToken: t?.hasToken ?? false,
			clearToken: false
		};
	}

	const save = () =>
		act(async () => {
			const d = draft!;
			await call(d.id === null ? 'POST' : 'PUT', d.id === null ? '' : `/${d.id}`, d);
			draft = null;
			tested = null;
			await load();
		});

	const remove = (id: number) =>
		act(async () => {
			await call('DELETE', `/${id}`);
			sure = null;
			await load();
		});

	const test = (id: number) =>
		act(async () => {
			tested = null;
			const a = await (await call('POST', `/${id}/test`)).json();
			const answer = a.status === null ? 'No answer' : `Answered ${a.status}`;
			tested = { id, ok: a.ok, text: a.text ? `${answer}: ${a.text}` : answer };
		});
</script>

<div class="blk" id="messages">
	<div class="blk-head">
		<div class="lhs">
			<h4>Message targets</h4>
			<span class="src">km_msg_targets</span>
		</div>
		<span class="rhs">
			{#if !draft}
				<button type="button" class="btn btn-accent" on:click={() => edit(null)}>Add target</button>
			{/if}
		</span>
	</div>
	<p class="blk-desc">
		Where "arrived", "left", silence and battery messages are sent. ntfy puts them on a phone
		through the ntfy app; a webhook gets them as JSON. Users choose a target by its name and do not
		see its address or token.
	</p>

	{#if error && !draft}<p class="msg err">{error}</p>{/if}

	<ul>
		{#each targets ?? [] as t (t.id)}
			<li>
				<div class="row">
					<div class="text">
						<span class="name">{t.name}</span>
						<span class="sub"
							>{t.kind} · {t.url}{t.hasToken ? ' · token stored' : ''} · {t.rules}
							{t.rules === 1 ? 'rule' : 'rules'}</span
						>
					</div>
					<div class="btns">
						<button type="button" class="abtn" disabled={busy} on:click={() => test(t.id)}
							>Send a test</button
						>
						<button type="button" class="abtn" disabled={busy} on:click={() => edit(t)}>Edit</button
						>
						<button
							type="button"
							class="abtn danger"
							disabled={busy}
							on:click={() => (sure === t.id ? remove(t.id) : (sure = t.id))}
							>{sure !== t.id
								? 'Delete'
								: t.rules
									? `Delete with ${t.rules} ${t.rules === 1 ? 'rule' : 'rules'}?`
									: 'Really delete?'}</button
						>
					</div>
				</div>
				{#if tested?.id === t.id}
					<p class="msg answer" class:ok={tested.ok} class:err={!tested.ok} role="status">
						{tested.text}
					</p>
				{/if}
			</li>
		{:else}
			{#if targets}<li class="empty">No target yet.</li>{/if}
		{/each}
	</ul>

	{#if draft}
		<form class="card" on:submit|preventDefault={save}>
			<div class="card-head">
				<h2>{draft.id === null ? 'Add target' : 'Edit target'}</h2>
			</div>
			<div class="fields">
				<label class="fld">
					<span>Name</span>
					<input bind:value={draft.name} maxlength="40" required autocomplete="off" />
				</label>
				<label class="fld">
					<span>Kind</span>
					<select bind:value={draft.kind}>
						<option value="ntfy">ntfy topic</option>
						<option value="webhook">Webhook</option>
					</select>
				</label>
				<label class="fld">
					<span>Address</span>
					<input
						type="url"
						bind:value={draft.url}
						required
						autocomplete="off"
						placeholder={draft.kind === 'ntfy'
							? 'https://ntfy.sh/your-long-topic-name'
							: 'https://example.org/hook'}
					/>
					{#if draft.kind === 'ntfy'}
						<span class="hint"
							>On a public server anyone who knows the topic reads it: make it long and random.</span
						>
					{/if}
				</label>
				<label class="fld">
					<span>Token (optional)</span>
					<input
						type="password"
						bind:value={draft.token}
						autocomplete="new-password"
						placeholder={draft.hasToken ? 'Stored: blank keeps it' : ''}
					/>
					<span class="hint">Sent as "Authorization: Bearer".</span>
				</label>
				{#if draft.hasToken}
					<label class="clear">
						<input type="checkbox" bind:checked={draft.clearToken} /> Remove the stored token
					</label>
				{/if}
			</div>
			{#if error}<p class="form-error">{error}</p>{/if}
			<div class="acts">
				<button type="submit" class="btn btn-accent" disabled={busy}>Save</button>
				<button type="button" class="btn btn-ghost" on:click={() => (draft = null)}>Cancel</button>
			</div>
		</form>
	{/if}
</div>

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		padding: 8px 0;
		border-top: 1px solid var(--km-divider-soft);
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 16px;
	}
	.text {
		display: flex;
		flex-direction: column;
		min-width: 0;
		flex: 1 1 220px;
	}
	.name {
		color: var(--km-text-strong);
		font-size: 0.875rem;
	}
	.sub,
	.empty {
		color: var(--km-text-muted);
		font-size: 0.75rem;
		overflow-wrap: anywhere;
	}
	.btns {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.answer {
		margin: 8px 0 0;
		overflow-wrap: anywhere;
	}
	.fields {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.clear {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 0.8125rem;
		color: var(--km-text);
	}
</style>
