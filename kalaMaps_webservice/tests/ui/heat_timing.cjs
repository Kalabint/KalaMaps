#!/usr/bin/env node
// Heatmap overlay timing on /map for one fixed view: a phone's newest drive at
// zoom 13, only Heatmap on, the map's devices and default range. Prints, per
// stage, the time to settle, the /api/heat requests and their bytes, the
// server's per-request stats and the paint workers' jobs. A measurement, not a
// pass/fail: the numbers depend on the machine, the browser and what the server and
// the database already hold.
//   cold      a fresh browser profile (no HTTP cache); the server's block cache is
//             cold too only on a server that has not served this view (restart it)
//   reload    the same profile reloaded (its HTTP cache)
//   pan       one screen width east from the settled reload
//   fresh     a second fresh profile (the server's cache from the loads before)
// Settled: the heat source shows its full tiles (not the previews), all loaded,
// and no /api/heat request in flight, for 1 s. Times are ms from navigation
// start (pan: from the panBy). Each stage prints the host's load average: a
// number taken with the load above the core count measures the contention.
// Usage: node tests/ui/heat_timing.cjs [base]   (NODE_PATH with puppeteer-core)
const os = require('os');
const { BASE, run, sleep, newestDrive, tripEnds } = require('./harness.cjs');

/** In the page before any script: room for every resource entry, and the heat workers' jobs timed. */
function instrument() {
	performance.setResourceTimingBufferSize(100000);
	window.__heatJobs = [];
	window.__longTasks = [];
	new PerformanceObserver((l) => {
		for (const e of l.getEntries()) window.__longTasks.push([e.startTime, e.duration]);
	}).observe({ type: 'longtask', buffered: true });
	const W = window.Worker;
	window.Worker = class extends W {
		constructor(url, opts) {
			super(url, opts);
			if (!String(url).includes('heatPaint')) return;
			const sent = new Map();
			const post = this.postMessage.bind(this);
			this.postMessage = (m, t) => {
				sent.set(m.id, [m.type, performance.now()]);
				return post(m, t);
			};
			this.addEventListener('message', (e) => {
				const s = sent.get(e.data.id);
				if (!s) return;
				sent.delete(e.data.id);
				window.__heatJobs.push([s[0], s[1], performance.now()]);
			});
		}
	};
}

/** In the page: the heat source is on its full tiles and all of them are in. */
function fullTilesIn() {
	const m = window.__kalaMap;
	const src = m?.getStyle()?.sources?.trackheat;
	const url = src?.tiles?.[0] ?? '';
	return !!url && !url.includes('&p=1') && m.isSourceLoaded('trackheat');
}

/** Polls until the heat settled (see the header); returns the page time it first held. */
async function settled(page, inflight, timeoutMs = 120000) {
	const t0 = Date.now();
	let since = null;
	while (Date.now() - t0 < timeoutMs) {
		const ok = inflight.size === 0 && (await page.evaluate(fullTilesIn).catch(() => false));
		if (!ok) since = null;
		else if (since === null) since = await page.evaluate(() => performance.now());
		else if ((await page.evaluate(() => performance.now())) - since >= 1000) return since;
		await sleep(50);
	}
	return null;
}

const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
const pct = (a, p) => {
	if (!a.length) return 0;
	const s = [...a].sort((x, y) => x - y);
	return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

/** The /api/heat requests of a stage: count, bytes, cache, server stats; worker jobs and long tasks after t0. */
async function report(page, label, t0, settleAt, responses) {
	const res = await page.evaluate((t0) => {
		const heat = performance
			.getEntriesByType('resource')
			.filter((e) => e.name.includes('/api/heat') && e.startTime >= t0);
		return {
			heat: heat.map((e) => [e.startTime, e.responseEnd, e.transferSize, e.encodedBodySize, e.responseStart - e.requestStart]),
			jobs: window.__heatJobs.filter((j) => j[1] >= t0),
			long: window.__longTasks.filter((l) => l[0] >= t0)
		};
	}, t0);
	const net = res.heat.filter((h) => h[2] > 0);
	const stats = responses.filter((r) => r.stats);
	const parts = {};
	for (const r of responses) for (const p of r.cache.split('+')) parts[p] = (parts[p] ?? 0) + 1;
	const byType = (t) => res.jobs.filter((j) => j[0] === t).map((j) => j[2] - j[1]);
	const first = res.heat.length ? Math.min(...res.heat.map((h) => h[0])) : null;
	const last = res.heat.length ? Math.max(...res.heat.map((h) => h[1])) : null;
	const f = (v) => (v === null ? '-' : Math.round(v - t0));
	const load = os.loadavg().map((l) => l.toFixed(1)).join(' ');
	console.log(
		`${label.padEnd(7)} [load ${load} on ${os.cpus().length} cores] settled ${f(settleAt)} ms | heat requests ${res.heat.length} (network ${net.length}, ` +
			`browser cache ${res.heat.length - net.length}), first ${f(first)} ms, last answer ${f(last)} ms, ` +
			`${(sum(res.heat, (h) => h[3]) / 1024).toFixed(0)} KB bodies, ${(sum(net, (h) => h[2]) / 1024).toFixed(0)} KB transferred`
	);
	if (net.length) {
		const ttfb = net.map((h) => h[4]);
		console.log(
			`        server: wait p50 ${Math.round(pct(ttfb, 50))} / p95 ${Math.round(pct(ttfb, 95))} / max ${Math.round(pct(ttfb, 100))} ms; ` +
				`parts ${JSON.stringify(parts)}; rows ${sum(stats, (r) => r.stats.rows)}, ` +
				`db ${sum(stats, (r) => r.stats.dbMs)} ms, decode ${sum(stats, (r) => r.stats.decodeMs)} ms, ` +
				`raster ${sum(stats, (r) => r.stats.rasterMs)} ms (sums over requests)`
		);
	}
	// Colour-scale jobs ('top'; 'hist' before they were top counts) and tile jobs.
	const scale = [...byType('top'), ...byType('hist')];
	const tile = byType('tile');
	console.log(
		`        workers: ${scale.length} colour-scale jobs (sum ${Math.round(sum(scale, (x) => x))} ms), ${tile.length} tile jobs ` +
			`(sum ${Math.round(sum(tile, (x) => x))} ms, p50 ${Math.round(pct(tile, 50))} ms), post to answer; ` +
			`main-thread long tasks ${res.long.length}, ${Math.round(sum(res.long, (l) => l[1]))} ms`
	);
}

/** A page in its own browser profile, instrumented, with the session and response capture. */
async function profilePage(browser, token, viewport) {
	const ctx = await browser.createBrowserContext();
	const page = await ctx.newPage();
	await page.setViewport(viewport);
	await page.setCookie({ name: 'km_session', value: token, url: BASE });
	await page.evaluateOnNewDocument(instrument);
	const inflight = new Set();
	const responses = [];
	page.on('request', (r) => r.url().includes('/api/heat') && inflight.add(r));
	page.on('requestfinished', (r) => inflight.delete(r));
	page.on('requestfailed', (r) => inflight.delete(r));
	page.on('response', (r) => {
		if (!r.url().includes('/api/heat')) return;
		const h = r.headers();
		responses.push({
			cache: h['x-heat-cache'] ?? '',
			stats: r.fromCache() ? null : JSON.parse(h['x-heat-stats'] ?? 'null')
		});
	});
	return { ctx, page, inflight, responses };
}

run(async ({ page, check, token }) => {
	const d = await newestDrive(page, 1);
	const ends = d && (await tripEnds(page, d));
	if (!check(!!ends, 'device 1: a drive to stand on')) return;
	const at = ends.first;
	const url = `${BASE}/map?longitude=${at.lng}&latitude=${at.lat}&zoom=13&pitch=0&bearing=0&layers=heat`;
	console.log(`view: ${url.replace(BASE, '')}`);
	const viewport = page.viewport();
	const browser = page.browser();

	const a = await profilePage(browser, token, viewport);
	await a.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
	await report(a.page, 'cold', 0, await settled(a.page, a.inflight), a.responses);

	a.responses.length = 0;
	await a.page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
	await report(a.page, 'reload', 0, await settled(a.page, a.inflight), a.responses);

	a.responses.length = 0;
	const tPan = await a.page.evaluate(() => {
		const t = performance.now();
		window.__kalaMap.panBy([window.innerWidth, 0], { animate: false });
		return t;
	});
	await report(a.page, 'pan', tPan, await settled(a.page, a.inflight), a.responses);
	await a.ctx.close();

	const b = await profilePage(browser, token, viewport);
	await b.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
	await report(b.page, 'fresh', 0, await settled(b.page, b.inflight), b.responses);
	await b.ctx.close();
});
