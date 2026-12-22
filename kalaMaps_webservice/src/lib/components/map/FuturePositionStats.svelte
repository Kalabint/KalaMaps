<script lang="ts">
	import { onMount, createEventDispatcher } from 'svelte';
	import { browser } from '$app/environment';
	import { followDevice, LiveData } from '$lib/stores/shared';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import { get } from 'svelte/store';
	import { scaleLinear } from 'd3-scale';
	import { select } from 'd3-selection';
	import { axisBottom } from 'd3-axis';
	import 'd3-transition';
	import { futurePositionStatsConfig } from '$lib/publicConfig';
	import { isMobile } from '$lib/stores/ui';

	// Optional replay override — when set, drives the component from trip replay
	// instead of live tracking stores. Updated externally at a throttled rate.
	export let replayPos: { lat: number; lon: number; course: number; speed: number } | null = null;

	const dispatch = createEventDispatcher<{ hide: void }>();

	let isTransparent = false;

	function toggleTransparency() {
		isTransparent = !isTransparent;
	}

	// dblclick asks the OWNER to hide us. The parent owns visibility — map page
	// = the `fupostaVisible` store, replay page = its `fupostaOpen` flag — so we
	// signal intent and keep no visibility state of our own (single source of truth).
	function hideComponent() {
		dispatch('hide');
	}

	interface BoxplotStats {
		p05: number;
		p25: number;
		p50: number;
		p75: number;
		p95: number;
		n: number;
		mean_speed?: number;
		stddev?: number;
		resolution?: string;
	}

	let apiData: {
		stats?: BoxplotStats;
		current?: BoxplotStats;
		resolution_used?: string;
	} | null = null;
	let isFetching: boolean = false;
	let currentSpeed = 0;
	let lastPlotUpdate = 0;

	// The answer depends on the place, the course and the hour. While none of them changes
	// there is nothing new to ask, so `answered` holds what the last answer was for.
	let answered: string | null = null;
	let request: AbortController | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	// Failed requests are repeated at doubling intervals up to this, not every 2 s.
	const RETRY_MAX_MS = 60000;
	let retryMs: number = futurePositionStatsConfig.plotUpdateThrottleMs;

	function queryKey(lat: number, lon: number, course: number) {
		return `${lat},${lon},${course},${Math.floor(Date.now() / 3600000)}`;
	}

	function schedule(ms: number) {
		clearTimeout(timer);
		timer = setTimeout(updateApiData, ms);
	}

	function stop() {
		clearTimeout(timer);
		request?.abort();
		request = null;
		isFetching = false;
		answered = null;
		retryMs = futurePositionStatsConfig.plotUpdateThrottleMs;
	}

	// Show a small "no data" symbol (instead of the boxplot) once the backend
	// returns 404 for enough distinct cells in a row — a single sparse cell
	// shouldn't blank the stats.
	let noData = false;
	const notFoundCells = new Set<string>();
	const NOT_FOUND_CELL_LIMIT = 5;

	async function fetchApiData(lat: number, lon: number, course: number) {
		if (isFetching) return;
		isFetching = true;
		const key = queryKey(lat, lon, course);
		const own = (request = new AbortController());
		let got = false;
		try {
			const url =
				`/api/fuposta?lat=${lat}&lon=${lon}` +
				(course !== null && course !== undefined ? `&course=${course}` : '');
			const response = await fetch(url, { signal: own.signal });
			if (response.ok) {
				// eslint-disable-next-line svelte/infinite-reactive-loop -- async update; apiData is not a dependency of any $: block
				apiData = await response.json();
				got = true;
				// Normalise fuposta v4 response → flat stats object
				const stats = apiData?.stats ?? apiData?.current ?? null;
				if (stats) {
					// data is back — clear the no-data streak and resume rendering
					notFoundCells.clear();
					// eslint-disable-next-line svelte/infinite-reactive-loop -- async update; noData is not a dependency of any $: block
					noData = false;
					renderBoxplot(stats, currentSpeed);
				}
			} else if (response.status === 404) {
				got = true;
				// no stats for this cell; count distinct cells and hide the display
				// once at least NOT_FOUND_CELL_LIMIT in a row come back empty
				const body = await response.json().catch(() => ({}));
				notFoundCells.add(body?.cell ?? `n${notFoundCells.size}`);
				if (notFoundCells.size >= NOT_FOUND_CELL_LIMIT) {
					// enough empty cells in a row — drop the plot, show the no-data symbol
					// eslint-disable-next-line svelte/infinite-reactive-loop -- async update; apiData is not a dependency of any $: block
					apiData = null;
					// eslint-disable-next-line svelte/infinite-reactive-loop -- async update; noData is not a dependency of any $: block
					noData = true;
				}
			}
		} catch (_) {
			// ignore network errors silently
		} finally {
			// after stop() this request is no longer the current one: it must not touch the state
			if (request === own) {
				isFetching = false;
				const throttle = futurePositionStatsConfig.plotUpdateThrottleMs;
				answered = got ? key : null;
				retryMs = got ? throttle : Math.min(retryMs * 2, RETRY_MAX_MS);
				schedule(retryMs);
			}
		}
	}

	function updateApiData() {
		const liveData = get(LiveData);
		const followDeviceId = get(followDevice);
		const latestPosition = followDeviceId ? liveData.positions?.[followDeviceId] : undefined;
		if (!latestPosition) return;
		const { latitude: lat, longitude: lon, course, speed } = latestPosition || {};
		if (lat === undefined || lon === undefined || course === undefined || speed === undefined)
			return;
		currentSpeed = speed * KNOTS_TO_KMH;
		if (queryKey(lat, lon, course) === answered) {
			schedule(futurePositionStatsConfig.plotUpdateThrottleMs);
			return;
		}
		// eslint-disable-next-line svelte/infinite-reactive-loop -- updates apiData/currentSpeed, neither a dependency of the calling $: block
		fetchApiData(lat, lon, course);
	}

	function updatePlotWithLiveData() {
		const now = Date.now();
		if (now - lastPlotUpdate < futurePositionStatsConfig.plotUpdateThrottleMs) return;
		lastPlotUpdate = now;
		const liveData = get(LiveData);
		const followDeviceId = get(followDevice);
		const latestPosition = followDeviceId ? liveData.positions?.[followDeviceId] : undefined;
		if (!latestPosition) return;
		const { speed } = latestPosition || {};
		if (speed === undefined) return;
		currentSpeed = speed * KNOTS_TO_KMH;
		const stats = apiData?.stats ?? apiData?.current ?? null;
		if (stats) renderBoxplot(stats, currentSpeed);
	}

	function cleanupBoxplot() {
		if (!browser) return;
		const el = document.getElementById('boxplot');
		if (el) el.innerHTML = '';
	}

	function renderBoxplot(data: BoxplotStats, speed: number) {
		if (!data) return;
		const width = 300;
		const height = 90;
		const margin = { top: 5, right: 5, bottom: 5, left: 5 };

		const minSpeed = Math.min(data.p05 ?? 0, speed);
		const maxSpeed = Math.max(data.p95 ?? 0, speed);

		const x = scaleLinear()
			.domain([minSpeed, maxSpeed])
			.range([margin.left, width - margin.right]);

		const y = scaleLinear()
			.domain([0, 1])
			.range([height - margin.bottom, margin.top]);

		const svg = select('#boxplot')
			.attr('viewBox', `0 0 ${width} ${height}`)
			.style('max-width', '100%')
			.style('height', 'auto')
			.style('overflow', 'visible');

		svg.selectAll('*').remove();

		const xAxis = svg
			.append('g')
			.attr('transform', `translate(0,${height - margin.bottom})`)
			.call(axisBottom(x).ticks(5));

		xAxis.selectAll('path').style('stroke', 'var(--km-paper-ink)');
		xAxis.selectAll('line').style('stroke', 'var(--km-paper-ink)');
		xAxis.selectAll('text').style('fill', 'var(--km-paper-ink)');

		const boxHeight = 30;
		const centerY = y(0.5);

		svg
			.append('rect')
			.attr('x', x(data.p25))
			.attr('y', centerY - boxHeight / 2)
			.attr('width', Math.max(0, x(data.p75) - x(data.p25)))
			.attr('height', boxHeight)
			.attr('fill', 'var(--km-paper-box)')
			.attr('stroke', 'var(--km-paper-ink)');

		svg
			.append('line')
			.attr('x1', x(data.p50))
			.attr('x2', x(data.p50))
			.attr('y1', centerY - boxHeight / 2)
			.attr('y2', centerY + boxHeight / 2)
			.attr('stroke', 'var(--km-paper-ink)')
			.attr('stroke-width', 2);

		svg
			.append('line')
			.attr('x1', x(data.p05))
			.attr('x2', x(data.p25))
			.attr('y1', centerY)
			.attr('y2', centerY)
			.attr('stroke', 'var(--km-paper-ink)')
			.attr('stroke-width', 2);

		svg
			.append('line')
			.attr('x1', x(data.p75))
			.attr('x2', x(data.p95))
			.attr('y1', centerY)
			.attr('y2', centerY)
			.attr('stroke', 'var(--km-paper-ink)')
			.attr('stroke-width', 2);

		svg
			.append('line')
			.attr('x1', x(data.p05))
			.attr('x2', x(data.p05))
			.attr('y1', centerY - boxHeight / 4)
			.attr('y2', centerY + boxHeight / 4)
			.attr('stroke', 'var(--km-paper-ink)')
			.attr('stroke-width', 2);

		svg
			.append('line')
			.attr('x1', x(data.p95))
			.attr('x2', x(data.p95))
			.attr('y1', centerY - boxHeight / 4)
			.attr('y2', centerY + boxHeight / 4)
			.attr('stroke', 'var(--km-paper-ink)')
			.attr('stroke-width', 2);

		svg
			.append('line')
			.attr('x1', x(speed))
			.attr('x2', x(speed))
			.attr('y1', centerY - boxHeight)
			.attr('y2', centerY + boxHeight)
			// theme-lint: data colour (median line of the box plot)
			.attr('stroke', 'red')
			.attr('stroke-width', 2);

		svg
			.append('text')
			.attr('x', width - margin.right)
			.attr('y', margin.top)
			.attr('text-anchor', 'end')
			.style('font-size', '12px')
			.style('fill', 'var(--km-paper-ink)')
			.text(data.n > 200000 ? 'Points: too many' : `Points: ${data.n}`);

		const cv = data.mean_speed && data.stddev != null ? data.stddev / data.mean_speed : null;
		if (cv !== null) {
			svg
				.append('text')
				.attr('x', width - margin.right)
				.attr('y', margin.top + 15)
				.attr('text-anchor', 'end')
				.style('font-size', '12px')
				.style('fill', 'var(--km-paper-ink)')
				.text(`CV: ${cv.toFixed(3)}`);
		}

		const resolution = apiData?.resolution_used ?? data?.resolution ?? null;
		if (resolution) {
			const isGrid = resolution.startsWith('grid_disk/');
			svg
				.append('text')
				.attr('x', width - margin.right)
				.attr('y', margin.top + 30)
				.attr('text-anchor', 'end')
				.style('font-size', '11px')
				.style('fill', isGrid ? 'var(--km-paper-grid-note)' : 'var(--km-paper-note)')
				.text(resolution);
		}
	}

	onMount(() => {
		updateApiData();
		const unsubscribe = LiveData.subscribe(() => {
			updatePlotWithLiveData();
		});
		return () => {
			unsubscribe();
			stop();
		};
	});

	// Replay mode: fetch when position prop changes (caller throttles the rate)
	$: if (replayPos) {
		currentSpeed = replayPos.speed;
		fetchApiData(replayPos.lat, replayPos.lon, replayPos.course);
	}

	// Live mode
	$: if (!replayPos) {
		if ($followDevice) {
			// eslint-disable-next-line svelte/infinite-reactive-loop -- updates non-dependency vars; block depends only on replayPos/$followDevice
			updateApiData();
		} else {
			stop();
			cleanupBoxplot();
			apiData = null;
			currentSpeed = 0;
			notFoundCells.clear();
			noData = false;
		}
	}
</script>

{#if replayPos || $followDevice}
	{#if apiData}
		<div
			class="api-data"
			class:transparent={isTransparent}
			class:mobile={$isMobile}
			role="button"
			tabindex="0"
			on:click={toggleTransparency}
			on:dblclick|stopPropagation={hideComponent}
			on:keydown={(e) => {
				if (e.key === 'Enter' || e.key === ' ') toggleTransparency();
			}}
		>
			<svg id="boxplot"></svg>
		</div>
	{:else if noData}
		<div class="no-data-symbol" class:mobile={$isMobile} title="No speed data for this area">
			<span class="material-icons">search_off</span>
		</div>
	{/if}
{/if}

<style>
	.api-data {
		position: absolute;
		top: 30px;
		right: 60px;
		background: var(--km-paper);
		border-radius: 8px;
		box-shadow: 0 2px 10px var(--km-paper-shadow-20);
		padding: 5px;
		min-width: 300px;
		min-height: 110px;
		max-width: 300px;
		max-height: 200px;
		overflow-y: auto;
		z-index: 100;
	}

	svg {
		display: block;
		margin: 5px auto;
	}

	.mobile {
		top: 80px;
	}

	.transparent {
		background: var(--km-paper-veil-50);
		box-shadow: none;
	}

	.no-data-symbol {
		position: absolute;
		top: 30px;
		right: 60px;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 34px;
		height: 34px;
		background: var(--km-paper);
		border-radius: 8px;
		box-shadow: 0 2px 10px var(--km-paper-shadow-20);
		color: var(--km-paper-faint);
		z-index: 100;
	}

	.no-data-symbol .material-icons {
		font-size: 22px;
	}

	.no-data-symbol.mobile {
		top: 80px;
	}
</style>
