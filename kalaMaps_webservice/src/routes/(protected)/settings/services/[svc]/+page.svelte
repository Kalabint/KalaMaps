<script lang="ts">
	import { apiFetch, makeSettingsResolvers, settingGroups } from '$lib/utils/settingsPage';
	import { serviceLabel } from '$lib/settingsNav';
	import PipelineFlow from '$lib/components/PipelineFlow.svelte';
	import type { FlowService, PipelineStatus } from '$lib/utils/pipelineFlow';
	import DeviceMultiSelect from '$lib/components/DeviceMultiSelect.svelte';
	import KmDateInput from '$lib/components/KmDateInput.svelte';
	import { localDayText, startOfDay, endOfDay } from '$lib/utils/dateField';
	import { page } from '$app/stores';
	import { onDestroy, tick } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { plainValue } from '$lib/utils/workerDetail';
	import { askConfirm } from '$lib/confirm/store';
	import {
		conflictText,
		isActive,
		jobOutcome,
		jobStateText,
		jobSubject,
		listedJobs
	} from '$lib/utils/jobStatus';
	import {
		activeJobsOf,
		deviceChoices,
		deviceCount,
		fetchParams,
		prunerParams,
		rebuildQuestion
	} from '$lib/utils/jobInputs';

	export let data;

	let errorMsg = '';
	let busy = false;

	// ---- settings editing (staged locally, saved per key) ----
	$: ({ overrideFor, effective } = makeSettingsResolvers(data.overrides, data.schema));

	async function api(method: string, path: string, body?: unknown): Promise<boolean> {
		busy = true;
		const r = await apiFetch(method, path, body);
		busy = false;
		errorMsg = r.message;
		return r.ok;
	}

	async function saveSetting(key: string, value: unknown) {
		await api('PUT', `/api/settings/${encodeURIComponent(key)}`, { value });
	}
	async function revertSetting(key: string) {
		await api('DELETE', `/api/settings/${encodeURIComponent(key)}`);
	}
	function onNumberChange(key: string, e: Event) {
		const v = parseFloat((e.target as HTMLInputElement).value);
		if (!isNaN(v)) saveSetting(key, v);
	}

	// ---- jobs ----
	// The page's load sets them; while one is queued or running, only the job list is read
	// again every 5 s, for its state and progress. When the last one ends, the page is
	// loaded once more, for what the job changed.
	let activeJobs = data.activeJobs;
	$: activeJobs = data.activeJobs;
	// The job the user queued last from this form, kept after it ends with its outcome until
	// they queue another or leave the page.
	type PageJob = (typeof data.activeJobs)[number];
	let myJob: PageJob | null = null;
	/** Messages beside a row's button: the refusal of an identical job. */
	let rowNote: Record<string, string> = {};
	$: names = Object.fromEntries(choices.map((c) => [c.id, c.name]));
	async function pollJobs() {
		const r = await fetch('/api/jobs?limit=100').catch(() => null);
		if (!r?.ok) return;
		const { jobs } = (await r.json()) as { jobs: PageJob[] };
		activeJobs = activeJobsOf(jobs, data.svc);
		if (myJob) {
			const now = jobs.find((j) => j.id === myJob!.id);
			if (now) myJob = now;
			else {
				// older than the list's window
				const one = await fetch(`/api/jobs/${myJob.id}`).catch(() => null);
				if (one?.ok) myJob = (await one.json()).job;
			}
		}
		if (activeJobs.length === 0) await invalidateAll();
	}
	let poll: ReturnType<typeof setInterval> | null = null;
	$: watching = activeJobs.length > 0 || (myJob !== null && isActive(myJob));
	$: if (watching && !poll) poll = setInterval(pollJobs, 5000);
	$: if (!watching && poll) {
		clearInterval(poll);
		poll = null;
	}
	onDestroy(() => poll && clearInterval(poll));
	// Job inputs: days from the calendar fields, devices by number (see jobInputs). The
	// fields hold Dates; jobInputs reads YYYY-MM-DD days, so the *Day strings below follow
	// them (empty field = empty string, the same meaning as before).
	let fetchFromD: Date | null = null;
	let fetchWhole = false;
	let fetchToD: Date | null = null;
	let backfillFromD: Date | null = null;
	let rebuildFromD: Date | null = null;
	let recheckFromD: Date | null = null;
	$: fetchFrom = localDayText(fetchFromD);
	$: fetchTo = localDayText(fetchToD);
	$: backfillFrom = localDayText(backfillFromD);
	$: rebuildFrom = localDayText(rebuildFromD);
	$: recheckFrom = localDayText(recheckFromD);
	// Job fields take no future day; the From/To pair limit each other (same day allowed).
	const endOfToday = () => endOfDay(new Date());
	// The Devices page links here with ?fetch=<device> to load a period of that device again.
	let fetchDevices: number[] = [Number($page.url.searchParams.get('fetch'))].filter(
		(id) => Number.isInteger(id) && id > 0
	);
	// Arriving at #fetch: the pipeline panel above loads after the page and makes it
	// taller, so jump once its status is in.
	let flow: PipelineStatus | null = null;
	let jumped = false;
	$: if (flow && !jumped && $page.url.hash === '#fetch') {
		jumped = true;
		tick().then(() => document.getElementById('fetch')?.scrollIntoView());
	}
	let backfillDevices: number[] = [];
	let rebuildDevices: number[] = [];
	let recheckDevices: number[] = [];
	$: choices = deviceChoices(data.devices, data.serverNames);

	function jobParams(kind: string): { params: Record<string, unknown> } | { error: string } {
		if (kind === 'loader.fetch')
			return fetchParams(fetchFrom, fetchTo, fetchDevices, new Date(), fetchWhole);
		if (kind === 'loader.recheck') return { params: prunerParams(recheckFrom, recheckDevices) };
		if (kind === 'pruner.backfill') return { params: prunerParams(backfillFrom, backfillDevices) };
		if (kind === 'pruner.rebuild') return { params: prunerParams(rebuildFrom, rebuildDevices) };
		return { params: {} };
	}

	/** A rebuild deletes before it builds: the dialog blocks its confirm this long. */
	const REBUILD_HOLD_S = 5;

	async function queueJob(kind: string) {
		const p = jobParams(kind);
		if ('error' in p) {
			errorMsg = p.error;
			return;
		}
		if (kind === 'pruner.rebuild' || kind === 'fuposta.rebuild') {
			const question =
				kind === 'pruner.rebuild'
					? rebuildQuestion(rebuildFrom, deviceCount(choices, rebuildDevices))
					: {
							title: 'Rebuild the statistics?',
							body:
								'The traffic statistics of all devices are deleted and built again from the ' +
								'thinned positions. This runs long.'
						};
			const ok = await askConfirm({
				...question,
				confirm: 'Rebuild',
				danger: true,
				holdSeconds: REBUILD_HOLD_S
			});
			if (!ok) return;
		}
		busy = true;
		const res = await fetch('/api/jobs', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ kind, params: p.params })
		}).catch(() => null);
		busy = false;
		errorMsg = '';
		rowNote = {};
		const body = await res?.json().catch(() => null);
		if (res?.ok) {
			myJob = body.job;
			// the new job is not in activeJobs until the page's load returns
			activeJobs = [...activeJobs, body.job];
		} else if (res?.status === 409 && body?.existing) {
			rowNote = { [kind]: conflictText(body.existing) };
		} else {
			errorMsg = body?.message ?? (res ? `${res.status} ${res.statusText}` : 'Request failed');
		}
		await invalidateAll();
	}

	// ---- tiers (pruner only) ----
	let tiers = data.tiers.map((t) => ({ ...t }));
	let tiersDirty = false;
	$: if (!tiersDirty) tiers = data.tiers.map((t) => ({ ...t }));

	function tierChanged() {
		tiersDirty = true;
	}
	function addTier() {
		// Keys are log2(distance_m), so a new tier is added at the FINE end: one
		// exponent below the current finest, with the matching distance.
		const finest = Math.min(4, ...tiers.map((t: { log2M: number }) => t.log2M));
		tiers = [
			...tiers,
			{ log2M: finest - 1, distanceM: 2 ** (finest - 1), timeMin: 1, minZoom: 22 }
		];
		tiersDirty = true;
	}
	function removeTier(i: number) {
		tiers = tiers.filter((_, idx) => idx !== i);
		tiersDirty = true;
	}
	function resetTiers() {
		tiers = data.tierDefaults.map((t) => ({ ...t }));
		tiersDirty = true;
	}
	function discardTiers() {
		tiersDirty = false;
		tiers = data.tiers.map((t) => ({ ...t }));
	}
	async function saveTiers() {
		if (await api('PUT', '/api/tiers', { tiers })) tiersDirty = false;
	}
	function serves(t: { minZoom: number }): string {
		const higher = tiers
			.map((x: { minZoom: number }) => x.minZoom)
			.filter((z: number) => z > t.minZoom)
			.sort((a: number, b: number) => a - b)[0];
		return higher === undefined ? `z${t.minZoom} – max` : `z${t.minZoom} – z${higher - 1}`;
	}

	/** What the worker does, in one plain line; SVC_SUB is the technical text beside it. */
	const SVC_PLAIN: Record<string, string> = {
		loader: 'Fetches new positions from Traccar into the input cache.',
		pruner: 'Picks from the input cache the positions the map draws at each zoom level.',
		fuposta:
			'Builds the traffic statistics (h3) from the thinned positions of devices that take part.'
	};
	/** A job's plain title and what it does; the kind and KIND_DESC are the internal texts. */
	const KIND_PLAIN: Record<string, { title: string; help: string }> = {
		'loader.fetch': {
			title: 'Fetch positions',
			help:
				'Loads positions from Traccar again, e.g. after positions were added to Traccar later ' +
				'(a track completed afterwards): the archive takes them in by itself. “Whole history” ' +
				'reads everything Traccar holds for the devices, to find such positions anywhere in the ' +
				'past. Without a start date it takes the last 365 days, without an end date up to now, ' +
				'without devices every device whose history is on.'
		},
		'loader.recheck': {
			title: 'Check the stored positions again',
			help:
				'Applies the position filter as it is set to the positions in the input cache, newest ' +
				'first, and prunes again where an answer changes. Without a date it goes back to the ' +
				'first stored position, without devices it takes all of them. It sees what came after ' +
				'each position, so it can also drop drift that the check on arrival let through.'
		},
		'pruner.run': {
			title: 'Prune new positions',
			help: 'Runs by itself at every interval while pruning is on.'
		},
		'pruner.backfill': {
			title: 'Prune a range again',
			help:
				'Replaces the thinned positions step by step, newest first. Without a date it starts at the ' +
				'first position, without devices it takes all of them.'
		},
		'pruner.rebuild': {
			title: 'Rebuild the thinned positions',
			help:
				'Deletes the thinned positions and prunes the input cache again: from the date on, or ' +
				'from the beginning without one; without devices, for all of them. What lies before ' +
				'the date or is no longer in the input cache is gone from the map. Runs long.'
		},
		'fuposta.rebuild': {
			title: 'Rebuild the statistics',
			help: 'Deletes the traffic statistics and builds them again from the thinned positions. Runs long.'
		}
	};

	const SVC_SUB: Record<string, string> = {
		pruner:
			'Tune the pruner and trigger admin-level rebuilds. Pipeline per band: despike pre-pass (E11: accuracy ceiling, implied-vs-device, dwell-excursion bracket) → robust two-state machine → chained LOD levels into km_pruned. The incremental prune runs continuously; snapshot rule: settings and tiers apply at the next run start, never mid-run.',
		fuposta:
			'The H3 ingestor container runs the continuous ingest plus a read-only Flask API (:5000). The line-hex engine reads km_pruned (post-despike, id-cursor) and UPSERTs km_h3_agg + coarse pre-rolls every tick — true per-cell occupancy, distance, accel/brake; no ingest-time speed floor (low speeds are a read-time filter). h3_mode (heavy = per-device + time-of-week into km_h3_stats; light = device-blind, hour-of-day, the default) is read live — flipping it triggers a background rebuild, and the worker card shows the mode the ingestor is actually running. One manual job: the full rebuild.'
	};

	const KIND_DESC: Record<string, string> = {
		'loader.recheck':
			'Despike over km_positions in pieces; writes is_spike only where the verdict differs, below the live edge, then queues pruner.backfill for what changed.',
		'pruner.run':
			'Continuous — the worker drains new positions from the stored cursor every tick while enabled. Reads pruner.* + km_tiers at each run start.',
		'pruner.backfill':
			'Re-prune a historical range or device set in place (band delete-and-replace, no wipe). A per-device rebuild shortcut in stats views enqueues the same job — one history.',
		'pruner.rebuild':
			'Destructive. Wipes km_pruned + cursor for the device set (ALL when empty), then re-prunes from from_fixtime (or full history). The result contains exactly the rebuilt window. Required after a tier change (mixed-era rule).'
	};

	// Per-device + purge kinds are not queued from this page
	$: visibleKinds = data.kinds.filter((k: { kind: string }) => !k.kind.endsWith('.purge_device'));
</script>

<svelte:head>
	<title>KalaMaps - Services · {serviceLabel(data.svc)}</title>
</svelte:head>

<div class="settings-content">
	<div class="ch">
		<h3>
			Services <span class="dim">· {serviceLabel(data.svc)}</span>
		</h3>
	</div>
	<p class="ch-sub">{SVC_PLAIN[data.svc] ?? ''}</p>
	{#if SVC_SUB[data.svc]}<p class="ch-sub internal">{SVC_SUB[data.svc]}</p>{/if}

	{#if errorMsg}
		<div class="notice warn">
			<span class="material-icons">error_outline</span><span>{errorMsg}</span>
		</div>
	{/if}

	<!-- Status -->
	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Status</h4>
				<span class="src">km_workers · live</span>
			</div>
		</div>
		<PipelineFlow current={data.svc as FlowService} bind:status={flow} />
	</div>

	<!-- Settings -->
	{#each settingGroups(data.schema, 'Settings') as [heading, rows], g (heading)}
		<div class="blk">
			<div class="blk-head">
				<div class="lhs">
					<h4>{heading}</h4>
					<span class="src">km_settings · {data.svc}.* · rendered from SettingSchema</span>
				</div>
				{#if g === 0}
					<span class="rhs internal"
						><span>{data.schema.length} keys · {data.overrides.length} overridden</span></span
					>
				{/if}
			</div>
			{#each rows as s (s.key)}
				{@const o = overrideFor(s.key)}
				<div class="set-row" class:overridden={!!o}>
					<div class="set-info">
						<div class="keyline">
							<span class="kkey">{s.label}</span>
							<span class="ikey internal">{s.key}</span>
							<span class="cbadge">{s.consumer}</span>
						</div>
						<div class="desc">{s.help}</div>
						<div class="desc internal">{s.description}</div>
					</div>
					<div class="set-ctl">
						{#if s.type === 'boolean'}
							<label class="toggle">
								<input
									type="checkbox"
									checked={effective(s.key) === true}
									disabled={busy}
									on:change={(e) => saveSetting(s.key, e.currentTarget.checked)}
								/>
								<span class="track"></span><span class="thumb"></span>
							</label>
						{:else if s.type === 'number'}
							<div style="display:flex;align-items:center;gap:8px;">
								<input
									class="num"
									type="number"
									step="any"
									min={s.min}
									max={s.max}
									aria-label={s.label}
									data-setting={s.key}
									value={effective(s.key)}
									disabled={busy}
									on:change={(e) => onNumberChange(s.key, e)}
								/>
								{#if s.unit}<span class="unit">{s.unit}</span>{/if}
							</div>
						{:else if s.type === 'enum'}
							<select
								class="km-select"
								disabled={busy}
								value={effective(s.key) ?? s.default}
								on:change={(e) => saveSetting(s.key, e.currentTarget.value)}
							>
								{#each s.enum ?? [] as opt (opt)}
									<option value={opt}>{opt}</option>
								{/each}
							</select>
						{/if}
						<span class="state">
							{#if o}
								<span class="override">Changed</span> ·
								<button class="revert" on:click={() => revertSetting(s.key)}>reset</button>
							{:else}
								Default: {plainValue(s.default)} {s.unit ?? ''}
							{/if}
						</span>
					</div>
				</div>
			{/each}
			{#if data.svc === 'fuposta'}
				<div class="notice internal">
					<span class="material-icons">shield</span>
					<span>
						Other ingestor knobs are env-class and restart-bound — <code>INGESTOR_CHUNK_SIZE</code>,
						<code>INGESTOR_SLEEP_S</code>, and the structural <code>INGESTOR_H3_RES</code> (changing
						it invalidates the whole table). They display read-only under System and never graduate to
						a setting.
					</span>
				</div>
			{/if}
		</div>
	{/each}

	<!-- Run jobs -->
	<div class="blk">
		<div class="blk-head">
			<div class="lhs">
				<h4>Run jobs</h4>
				<span class="src">km_jobs · {data.svc} owns these kinds</span>
			</div>
			<span class="rhs internal"><span>POST /api/jobs</span></span>
		</div>
		{#each visibleKinds as k (k.kind)}
			{@const mine = myJob?.kind === k.kind ? myJob : null}
			{@const others = listedJobs(
				activeJobs.filter((j) => j.kind === k.kind),
				mine?.id
			)}
			<div class="act-row" id={k.kind === 'loader.fetch' ? 'fetch' : undefined}>
				<div class="act-info">
					<div class="act-kind">
						{KIND_PLAIN[k.kind]?.title ?? k.kind}
						{#if KIND_PLAIN[k.kind]}<span class="ikey internal">{k.kind}</span>{/if}
					</div>
					<div class="act-desc">{KIND_PLAIN[k.kind]?.help ?? KIND_DESC[k.kind] ?? ''}</div>
					{#if KIND_PLAIN[k.kind] && KIND_DESC[k.kind]}
						<div class="act-desc internal">{KIND_DESC[k.kind]}</div>
					{/if}
					{#if k.kind === 'loader.fetch'}
						<div class="act-params">
							<label class="pdate"
								><span>From</span><KmDateInput
									dateOnly
									width="150px"
									bind:value={fetchFromD}
									max={endOfDay(fetchToD ?? new Date())}
									disabled={fetchWhole}
								/></label
							>
							<label class="pdate"
								><span>To</span><KmDateInput
									dateOnly
									width="150px"
									bind:value={fetchToD}
									min={fetchFromD ? startOfDay(fetchFromD) : undefined}
									max={endOfToday()}
									disabled={fetchWhole}
								/></label
							>
							<label class="pwhole"
								><input type="checkbox" bind:checked={fetchWhole} /><span>Whole history</span
								></label
							>
							<div class="pdevices">
								<span>Devices</span>
								<DeviceMultiSelect
									devices={choices}
									name="fetchDevices"
									selected={fetchDevices}
									placeholder="All devices — click to choose"
									on:change={(e) => (fetchDevices = e.detail)}
								/>
							</div>
						</div>
					{:else if k.kind === 'loader.recheck'}
						<div class="act-params">
							<label class="pdate"
								><span>From</span><KmDateInput
									dateOnly
									width="150px"
									bind:value={recheckFromD}
									max={endOfToday()}
								/></label
							>
							<div class="pdevices">
								<span>Devices</span>
								<DeviceMultiSelect
									devices={choices}
									name="recheckDevices"
									placeholder="All devices — click to choose"
									on:change={(e) => (recheckDevices = e.detail)}
								/>
							</div>
						</div>
					{:else if k.kind === 'pruner.backfill'}
						<div class="act-params">
							<label class="pdate"
								><span>From</span><KmDateInput
									dateOnly
									width="150px"
									bind:value={backfillFromD}
									max={endOfToday()}
								/></label
							>
							<div class="pdevices">
								<span>Devices</span>
								<DeviceMultiSelect
									devices={choices}
									name="backfillDevices"
									placeholder="All devices — click to choose"
									on:change={(e) => (backfillDevices = e.detail)}
								/>
							</div>
						</div>
					{:else if k.kind === 'pruner.rebuild'}
						<div class="act-params">
							<label class="pdate"
								><span>From</span><KmDateInput
									dateOnly
									width="150px"
									bind:value={rebuildFromD}
									max={endOfToday()}
								/></label
							>
							<div class="pdevices">
								<span>Devices</span>
								<DeviceMultiSelect
									devices={choices}
									name="rebuildDevices"
									placeholder="All devices — click to choose"
									on:change={(e) => (rebuildDevices = e.detail)}
								/>
							</div>
						</div>
					{/if}
				</div>
				<div class="act-ctl">
					{#if k.kind === 'pruner.rebuild' || k.kind === 'fuposta.rebuild'}
						<button
							class="btn btn-run btn-danger-ghost"
							disabled={busy}
							on:click={() => queueJob(k.kind)}
						>
							<span class="material-icons">warning</span>Rebuild…
						</button>
					{:else}
						<button class="btn btn-run" disabled={busy} on:click={() => queueJob(k.kind)}>
							<span class="material-icons">play_arrow</span>Queue
						</button>
					{/if}
					{#if rowNote[k.kind]}<span class="job-note">{rowNote[k.kind]}</span>{/if}
					{#if mine}
						{@const out = jobOutcome(mine)}
						{#if out}
							<span class="job-line {out.tone}"
								>#{mine.id} · {out.text}<span class="for">{jobSubject(mine, names)}</span></span
							>
						{:else}
							<span class="run-now">
								<span class="dot"></span>{jobStateText(mine, activeJobs)}
								<span class="for">{jobSubject(mine, names)}</span>
							</span>
						{/if}
					{/if}
					{#each others.shown as j (j.id)}
						<span class="run-now other">
							<span class="dot"></span>{jobStateText(j, activeJobs)}
							<span class="for">{jobSubject(j, names)}</span>
						</span>
					{/each}
					{#if others.moreAutomatic}
						<span class="run-now other">and {others.moreAutomatic} more automatic</span>
					{/if}
				</div>
			</div>
		{/each}
	</div>

	<!-- Cadence -->
	{#if data.svc === 'pruner'}
		<div class="blk internal">
			<div class="blk-head">
				<div class="lhs">
					<h4>Cadence</h4>
					<span class="src">continuous worker — not a scheduled job</span>
				</div>
			</div>
			<div class="notice">
				<span class="material-icons">autorenew</span>
				<span>
					The incremental prune is continuous — the worker drains new positions from the cursor
					every tick while <code>pruner.enabled</code> is on, re-reading <code>pruner.*</code> +
					<code>km_tiers</code> at each run start. Pause it with the
					<code>pruner.enabled</code> toggle above.
				</span>
			</div>
		</div>
	{:else if data.svc === 'fuposta'}
		<div class="blk internal">
			<div class="blk-head">
				<div class="lhs">
					<h4>Automation</h4>
					<span class="src">self-managed</span>
				</div>
			</div>
			<div class="notice">
				<span class="material-icons">autorenew</span>
				<span>
					The H3 ingestor runs itself — it refreshes its materialized views on the ingestor's own
					internal timer and reconciles device opt-outs on its devscan. A device that leaves the
					statistics queues the full rebuild by itself; the same rebuild can be queued above.
				</span>
			</div>
		</div>
	{:else}
		<div class="blk internal">
			<div class="blk-head">
				<div class="lhs">
					<h4>Cadence</h4>
					<span class="src">continuous worker — not a scheduled job</span>
				</div>
			</div>
			<div class="notice">
				<span class="material-icons">autorenew</span>
				<span>
					The loader polls every device each tick (<code>loader.tick_seconds</code>) and drains
					catch-up work round-robin between ticks. Backfills and full-history pulls are demand jobs
					(<code>loader.fetch</code>, above), not timers — there is nothing to schedule.
				</span>
			</div>
		</div>
	{/if}

	<!-- LOD tiers (pruner only) -->
	{#if data.svc === 'pruner'}
		<div class="blk">
			<div class="blk-head">
				<div class="lhs">
					<h4>LOD tiers</h4>
					<span class="src">km_tiers · add / remove freely · picked up next run</span>
				</div>
				<span class="rhs">
					<button class="reset-link" title="Restore the default tiers" on:click={resetTiers}>
						<span class="material-icons">restart_alt</span>Reset to default
					</button>
				</span>
			</div>
			<div class="tscroll">
				<table class="dtable">
					<thead>
						<tr>
							<th style="width:64px">LOD</th>
							<th class="num">Distance (m)</th>
							<th class="num">Time (min)</th>
							<th class="num">Min zoom</th>
							<th style="width:110px">Serves</th>
							<th style="width:44px"></th>
						</tr>
					</thead>
					<tbody>
						{#each tiers as t, i (i)}
							<tr>
								<td><span class="lodtag">{t.log2M}</span></td>
								<td class="num"
									><input
										class="cellinput"
										type="number"
										step="any"
										bind:value={t.distanceM}
										on:input={tierChanged}
									/></td
								>
								<td class="num"
									><input
										class="cellinput"
										type="number"
										step="any"
										bind:value={t.timeMin}
										on:input={tierChanged}
									/></td
								>
								<td class="num"
									><input
										class="cellinput"
										type="number"
										bind:value={t.minZoom}
										on:input={tierChanged}
									/></td
								>
								<td
									><span class="mono" style="font-size:11.5px;color:var(--km-text-muted)"
										>{serves(t)}</span
									></td
								>
								<td class="num">
									<button class="trow-x" title="Remove tier" on:click={() => removeTier(i)}>
										<span class="material-icons">close</span>
									</button>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<button class="add-row-btn" on:click={addTier}
				><span class="material-icons">add</span>Add tier</button
			>
			<div class="notice">
				<span class="material-icons">info</span>
				<span>
					Changes apply from the next run. Run “Rebuild the thinned positions” afterwards: positions
					pruned before the change keep the old tiers.
				</span>
			</div>
			<div class="notice internal">
				<span class="material-icons">info</span>
				<span>
					Add or remove tiers freely — replace-all save validates unique lod/min_zoom and monotonic
					distance/time. The pruner picks up the new pyramid at its next run start (snapshot rule),
					and the MVT endpoint maps zoom→tier from it. Reset to default restores the seeded 13-tier
					ladder.
				</span>
			</div>
			{#if tiersDirty}
				<div class="set-footer">
					<span class="dirty"><span class="material-icons">edit</span>tiers changed</span>
					<span class="spacer"></span>
					<button class="btn btn-ghost" on:click={discardTiers}>Discard</button>
					<button class="btn btn-accent" disabled={busy} on:click={saveTiers}>Save changes</button>
				</div>
			{/if}
		</div>
	{/if}
</div>
