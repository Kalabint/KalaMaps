<!-- All the user's message rules: switch, what each says, where it goes, when it last went. -->
<script lang="ts">
	import { changeRule, messageRules, removeRule } from '$lib/stores/messageRules';
	import {
		HOURS_MAX,
		HOURS_MIN,
		PERCENT_MAX,
		PERCENT_MIN,
		ruleText,
		type Extra,
		type RuleView
	} from '$lib/utils/messages';

	const ICONS = {
		arrives: 'login',
		leaves: 'logout',
		silent: 'signal_wifi_off',
		battery: 'battery_alert'
	};
	const SAYS: [Extra, string][] = [
		['withPlace', 'Name of the place'],
		['withLink', 'Link to the drive'],
		['withCoords', 'Coordinates']
	];

	/** The row whose settings are shown. */
	let open = $state<number | null>(null);
	/** The row whose Delete was tapped once. */
	let sure = $state<number | null>(null);
	let busy = $state(false);
	let err = $state('');

	async function act(what: () => Promise<void>): Promise<void> {
		busy = true;
		err = '';
		try {
			await what();
		} catch (e) {
			err = e instanceof Error ? e.message : String(e);
		}
		busy = false;
	}

	const when = (iso: string) =>
		new Date(iso).toLocaleString('en-GB', {
			day: 'numeric',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit'
		});

	function status(r: RuleView): { text: string; bad: boolean } {
		if (!r.enabled) return { text: 'Off', bad: false };
		if (!r.active) return { text: 'Paused: the device is not available to you', bad: true };
		if (r.problem) return { text: r.problem, bad: true };
		if (r.lastSentAt) return { text: `Last sent ${when(r.lastSentAt)}`, bad: false };
		if (r.learning) return { text: 'Needs a week of positions first', bad: false };
		return { text: 'Not sent yet', bad: false };
	}

	/** Extras a rule of this kind can carry: silence and battery happen at no drive or place. */
	const says = (r: RuleView) =>
		SAYS.filter(([k]) => r.placeId !== null || (k === 'withCoords' && r.kind === 'battery'));

	function number(r: RuleView, e: Event): void {
		const input = e.currentTarget as HTMLInputElement;
		const v = Math.round(input.valueAsNumber);
		if (!input.checkValidity() || Number.isNaN(v)) {
			input.value = String(r.hours ?? r.percent);
			return;
		}
		void act(() => changeRule(r.id, r.kind === 'silent' ? { hours: v } : { percent: v }));
	}
</script>

<ul>
	{#each $messageRules?.rules ?? [] as r (r.id)}
		{@const s = status(r)}
		<li>
			<div class="row">
				<span class="material-icons ic">{ICONS[r.kind]}</span>
				<button
					type="button"
					class="what"
					aria-expanded={open === r.id}
					onclick={() => (open = open === r.id ? null : r.id)}
				>
					<span class="name">{ruleText(r)}</span>
					<span class="sub" class:bad={s.bad}>{r.target} · {s.text}</span>
				</button>
				<label class="toggle">
					<input
						type="checkbox"
						aria-label={`${ruleText(r)}: on`}
						checked={r.enabled}
						disabled={busy}
						onchange={(e) => {
							const enabled = e.currentTarget.checked;
							void act(() => changeRule(r.id, { enabled }));
						}}
					/>
					<span class="track"></span><span class="thumb"></span>
				</label>
			</div>
			{#if open === r.id}
				<div class="more">
					{#if says(r).length}
						<p>The message names the device, the event and its time. Also send:</p>
						{#each says(r) as [k, label] (k)}
							<label class="check">
								<input
									type="checkbox"
									checked={r[k]}
									disabled={busy}
									onchange={(e) => {
										const on = e.currentTarget.checked;
										void act(() => changeRule(r.id, { [k]: on }));
									}}
								/>
								{label}
							</label>
						{/each}
					{:else}
						<p>The message names the device, the event and its time.</p>
					{/if}
					{#if r.kind === 'silent' || r.kind === 'battery'}
						<label class="field">
							{r.kind === 'silent' ? 'After hours of silence' : 'Below percent'}
							<input
								type="number"
								min={r.kind === 'silent' ? HOURS_MIN : PERCENT_MIN}
								max={r.kind === 'silent' ? HOURS_MAX : PERCENT_MAX}
								value={r.hours ?? r.percent}
								disabled={busy}
								onchange={(e) => number(r, e)}
							/>
						</label>
					{/if}
					<label class="field">
						Send to
						<select
							class="km-select"
							value={r.targetId}
							disabled={busy}
							onchange={(e) => {
								const targetId = Number(e.currentTarget.value);
								void act(() => changeRule(r.id, { targetId }));
							}}
						>
							{#each $messageRules?.targets ?? [] as t (t.id)}
								<option value={t.id}>{t.name}</option>
							{/each}
						</select>
					</label>
					<button
						type="button"
						class="del"
						disabled={busy}
						onclick={() => (sure === r.id ? void act(() => removeRule(r.id)) : (sure = r.id))}
						>{sure === r.id ? 'Really delete?' : 'Delete'}</button
					>
				</div>
			{/if}
		</li>
	{:else}
		{#if $messageRules}
			<li class="none">
				No rules yet. Make one on a place (arrives, leaves) or on a device's card (silence,
				battery).
			</li>
		{/if}
	{/each}
</ul>
{#if err}<p class="bad" role="alert">{err}</p>{/if}

<style>
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		padding: 6px 0;
		border-bottom: 1px solid var(--km-divider-soft);
		font-size: 13px;
	}
	li:last-child {
		border-bottom: none;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.ic {
		font-size: 18px;
		color: var(--km-text-muted);
	}
	.what {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		padding: 4px 0;
		background: none;
		border: none;
		color: var(--km-text);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.sub,
	.none,
	p {
		color: var(--km-text-muted);
		font-size: 12px;
	}
	p {
		margin: 0;
	}
	.bad {
		color: var(--km-warn-soft);
	}
	.more {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 8px;
		padding: 8px 0 4px 28px;
	}
	.check,
	.field {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 28px;
	}
	.check input {
		width: 16px;
		height: 16px;
		accent-color: var(--km-primary);
	}
	.field input {
		width: 70px;
		box-sizing: border-box;
		padding: 7px 9px;
		background: var(--km-surface-sunk);
		color: var(--km-text-strong);
		border: 1px solid var(--km-border);
		border-radius: var(--km-r-sm);
		font: inherit;
	}
	.del {
		min-height: 32px;
		padding: 2px 10px;
		background: none;
		border: 1px solid var(--km-line-soft);
		border-radius: 6px;
		color: var(--km-danger);
		font: inherit;
		font-size: 12px;
		cursor: pointer;
	}
</style>
