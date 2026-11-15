#!/usr/bin/env node
// Live delta (/statistics/live-delta) on a recorded drive fed through the live
// path: the relay socket is replaced in the page (harness liveShim) and the
// drive's raw km_positions fixes are sent to it as relay frames, so traccar_ws,
// LiveData, the fly-by engine, route-stats and predict-path all run as live.
// For a phone and a car: after part of the drive, the five readouts
// (delta so far, arrival, speed, acceleration, pace) carry numbers, the band
// chart draws its bands and lines, and the map draws the priced pieces.
// Usage: node tests/ui/live_delta.cjs [base]
//   KM_SPEEDUP (default 12) feed rate over recorded time; KM_FEED_S (default 300)
//   recorded seconds fed; KM_SHOT=<prefix> saves a screenshot per device.
const ui = require('./harness.cjs');

const SPEEDUP = Number(process.env.KM_SPEEDUP ?? 12);
const FEED_S = Number(process.env.KM_FEED_S ?? 300);

/**
 * The fix the feed stops at: the first past FEED_S of recorded time with this and
 * the three before it at 20 km/h or more, so speed and acceleration have live
 * values to compare (a stop has none by design). Else the last fix.
 */
function cutAt(fixes) {
	const t0 = Date.parse(fixes[0].fixTime);
	const kmh = (i) => (fixes[i].speed ?? 0) * 1.852;
	for (let i = 3; i < fixes.length; i++)
		if (Date.parse(fixes[i].fixTime) - t0 >= FEED_S * 1000 && [0, 1, 2, 3].every((k) => kmh(i - k) >= 20))
			return i;
	return fixes.length - 1;
}

/** In the page: the readouts' text and what the chart and the map draw. */
function readState() {
	const num = (k) => {
		const e = document.querySelector(`[data-testid="live-delta"] [data-k="${k}"]`);
		return e
			? {
					v: e.querySelector('.v')?.textContent.replace(/\s+/g, ' ').trim() ?? '',
					s: e.querySelector('.s')?.textContent.replace(/\s+/g, ' ').trim() ?? ''
				}
			: null;
	};
	const d = (sel) => document.querySelector(`.ldc ${sel}`)?.getAttribute('d')?.length ?? 0;
	const deck = window.__kalaMap?._controls.find((c) => c._deck)?._deck;
	const layers = deck ? deck.props.layers.flat(Infinity).filter(Boolean) : [];
	const pieces = layers.find((l) => l.id === 'live-delta-pieces-core');
	const ahead = layers.find((l) => l.id === 'live-delta-ahead-core');
	return {
		status: document.querySelector('.ld-status')?.textContent.replace(/\s+/g, ' ').trim() ?? '',
		delta: num('delta'),
		arrival: num('arrival'),
		speed: num('speed'),
		accel: num('accel'),
		pace: num('pace'),
		chart: {
			band: [...document.querySelectorAll('.ldc path.band')].map((p) => p.getAttribute('d').length),
			own: [...document.querySelectorAll('.ldc path.own')].map((p) => p.getAttribute('d').length),
			delta: d('path.delta'),
			proj: !!document.querySelector('.ldc line.proj')
		},
		mapPieces: pieces ? pieces.props.data.length : 0,
		prediction: ahead ? ahead.props.data[0].path.length : 0,
		live: layers.some((l) => l.id === 'live-track-scatterplot-layer')
	};
}

ui.run(async ({ page, check, base }) => {
	await page.evaluateOnNewDocument(ui.liveShim);
	await page.goto(`${base}/api/devices`);
	const devices = await ui.api(page, '/api/devices');
	for (const drive of ui.LIVE_DRIVES) {
		const dev = devices.find((d) => d.id === drive.deviceId);
		if (!check(!!dev, `device ${drive.deviceId} is visible to the session`)) continue;
		const tag = `device ${drive.deviceId} (${dev.name})`;
		const fixes = ui.recordedDrive(dev.serverId, drive.deviceId, drive.from, drive.to);
		if (!check(fixes.length > 100, `${tag}: recorded drive has fixes`, `${fixes.length}`)) continue;

		const key = `${dev.serverId}:${dev.id}`;
		await page.goto(`${base}/statistics/live-delta?device=${encodeURIComponent(key)}`, {
			waitUntil: 'networkidle2',
			timeout: 60000
		});
		await page.waitForSelector('[data-testid="live-delta"]', { timeout: 30000 });
		const t0 = Date.now();
		const fed = await ui.feedLive(page, fixes.slice(0, cutAt(fixes) + 1), { speedup: SPEEDUP });
		// The last rebuild and prediction settle.
		await ui.sleep(3000);
		const s = await page.evaluate(readState);
		console.log(
			`     ${tag}: fed ${fed} fixes, ${fixes[0].fixTime} to ${fixes[fed - 1].fixTime}, in ${((Date.now() - t0) / 1000).toFixed(0)} s`
		);
		for (const k of ['delta', 'arrival', 'speed', 'accel', 'pace'])
			console.log(`     ${k.padEnd(7)} ${s[k]?.v ?? '-'}  |  ${s[k]?.s ?? '-'}`);
		console.log(`     status  ${s.status}`);

		check(/cells with history/.test(s.status), `${tag}: a. the corridor is priced`, s.status);
		check(
			/^\d+ km\/h$/.test(s.speed?.v ?? '') && /^usual \d+ \(\d+–\d+\) · you p\d+ · stopped here \d+ %/.test(s.speed?.s ?? ''),
			`${tag}: a/b. speed now against the usual here`,
			`${s.speed?.v} | ${s.speed?.s}`
		);
		check(
			s.chart.band.length === 2 && s.chart.band.every((n) => n > 50) && s.chart.own.every((n) => n > 20),
			`${tag}: b. the band chart draws the usual bands and this drive`,
			JSON.stringify(s.chart)
		);
		check(s.mapPieces > 5, `${tag}: b. the map colours the drive so far per piece`, `${s.mapPieces} pieces`);
		check(
			/^\d\d:\d\d:\d\d$/.test(s.arrival?.v ?? '') && /km ahead · usual \d+:\d\d · yours \d+:\d\d · [+−]\d+ s there · \d+ % priced$/.test(s.arrival?.s ?? ''),
			`${tag}: c. arrival at the end of the predicted path`,
			`${s.arrival?.v} | ${s.arrival?.s}`
		);
		check(s.prediction > 2, `${tag}: c. the predicted path is on the map`, `${s.prediction} points`);
		check(
			/^\d+ s (lost|gained|on usual)$/.test(s.delta?.v ?? '') &&
				/^you \d+:\d\d · usual \d+:\d\d · \d+\.\d km, \d+ % priced$/.test(s.delta?.s ?? '') &&
				s.chart.delta > 20 &&
				s.chart.proj,
			`${tag}: d. delta so far, its line and its projection`,
			`${s.delta?.v} | ${s.delta?.s}`
		);
		check(
			/^[+−]\d+\.\d m\/s²$/.test(s.accel?.v ?? '') &&
				/^usual [+−]\d+\.\d … [+−]\d+\.\d( · harder than \d+ % of (braking|accelerating) here)?$/.test(
					s.accel?.s ?? ''
				),
			`${tag}: e. acceleration now against the usual here`,
			`${s.accel?.v} | ${s.accel?.s}`
		);
		check(s.live, `${tag}: the live layer is drawn`);
		if (process.env.KM_SHOT) {
			// Close enough to read the pieces' colours; the follow keeps the device centred.
			await page.evaluate(() => window.__kalaMap.setZoom(14));
			await ui.sleep(2500);
			const path = `${process.env.KM_SHOT}-device${drive.deviceId}.png`;
			await page.screenshot({ path });
			console.log(`     screenshot ${path}`);
		}
	}
});
