#!/usr/bin/env node
// Live delta (/insights/live-delta) on a recorded drive fed through the live
// path: the relay socket is replaced in the page (harness liveShim) and the
// drive's raw km_positions fixes are sent to it as relay frames, so traccar_ws,
// LiveData, the fly-by engine, route-stats and predict-path all run as live.
// For a phone and a car: after part of the drive, the five readouts
// (delta so far, arrival, speed, acceleration, pace) carry numbers, the band
// chart draws its heat and lines, and the map draws the priced pieces and the
// predicted path in its speed colours.
// Then the phone standing: a drive that ends in a long stop with GPS scatter and
// speed jitter, and a feed of standing only. Standing is no travel: the page shows
// "Not moving" and no delta, prediction or acceleration verdict.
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

/**
 * A phone: a train ride, a walk, then standing
 * at one place with fixes up to 20 m apart and reported speeds up to 13 km/h.
 * `movingAt` is a fix time at which it is on the train, checked on the way.
 */
const STOPS = [
	{
		name: 'a drive ending in a long stop',
		deviceId: 1,
		from: '2026-11-15T22:20:00Z',
		to: '2026-11-15T22:50:00Z',
		movingAt: '2026-11-15T22:26:00Z'
	},
	{ name: 'standing only', deviceId: 1, from: '2026-11-15T22:40:00Z', to: '2026-11-15T22:56:00Z' }
];
const STOP_SPEEDUP = Number(process.env.KM_STOP_SPEEDUP ?? 20);

/**
 * One tracker: north along a road, a few minutes at the far end,
 * then back south over the same road and onto a motorway. An
 * out-and-back on one road: the travel's own seconds must stay within the time
 * since it set off, at each `marks` instant.
 */
const BACKTRACK = {
	deviceId: 41,
	from: '2026-11-16T07:19:00Z',
	marks: ['2026-11-16T07:38:30Z', '2026-11-16T07:45:30Z']
};

/** "m:ss" → seconds. */
const secs = (mmss) => {
	const [m, s] = mmss.split(':').map(Number);
	return m * 60 + s;
};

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
	const start = document.querySelector('[data-testid="live-delta"] [data-k="delta"]')?.dataset.start;
	const ahead = layers.find((l) => l.id === 'live-delta-ahead-core');
	return {
		status: document.querySelector('.ld-status')?.textContent.replace(/\s+/g, ' ').trim() ?? '',
		delta: num('delta'),
		arrival: num('arrival'),
		speed: num('speed'),
		accel: num('accel'),
		pace: num('pace'),
		chart: {
			// Painted pixels of the speed row's heat.
			heat: (() => {
				const c = document.querySelector('.ldc .heat canvas');
				if (!c?.width) return 0;
				const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
				return px.filter((v, i) => i % 4 === 3 && v > 0).length;
			})(),
			own: [...document.querySelectorAll('.ldc path.own')].map((p) => p.getAttribute('d').length),
			delta: d('path.delta'),
			proj: !!document.querySelector('.ldc path.proj[data-outlook]')
		},
		state: num('state'),
		start: start ? Number(start) : null,
		mapPieces: pieces ? pieces.props.data.length : 0,
		prediction: ahead ? ahead.props.data.length : 0,
		aheadColours: ahead ? new Set(ahead.props.data.map((d) => String(ahead.props.getColor(d)))).size : 0,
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
		await page.goto(`${base}/insights/live-delta?device=${encodeURIComponent(key)}`, {
			waitUntil: 'networkidle2',
			timeout: 60000
		});
		await page.waitForSelector('[data-testid="live-delta"]', { timeout: 30000 });
		const first = await page.evaluate(readState);
		check(
			/waiting for the first fix$/.test(first.status) &&
				!first.state &&
				!first.delta &&
				!first.speed &&
				!first.accel,
			`${tag}: before the first fix it waits and says nothing about the travel`,
			first.status
		);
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
			/^\d+ km\/h$/.test(s.speed?.v ?? '') && /^usual \d+ \(\d+–\d+\) · p\d+ · stopped here \d+ %/.test(s.speed?.s ?? ''),
			`${tag}: a/b. speed now against the usual here`,
			`${s.speed?.v} | ${s.speed?.s}`
		);
		check(
			s.chart.heat > 1000 && s.chart.own.every((n) => n > 20),
			`${tag}: b. the chart draws the speeds driven here as heat, and this drive`,
			JSON.stringify(s.chart)
		);
		check(s.mapPieces > 5, `${tag}: b. the map colours the drive so far per piece`, `${s.mapPieces} pieces`);
		check(
			/^\d\d:\d\d:\d\d$/.test(s.arrival?.v ?? '') && /km ahead · usual \d+:\d\d · expected \d+:\d\d · [+−]\d+ s there · \d+ % priced$/.test(s.arrival?.s ?? ''),
			`${tag}: c. arrival at the end of the predicted path`,
			`${s.arrival?.v} | ${s.arrival?.s}`
		);
		check(s.prediction > 2, `${tag}: c. the predicted path is on the map`, `${s.prediction} hops`);
		check(
			s.aheadColours > 1,
			`${tag}: c. the predicted path is in its speed colours, not one`,
			`${s.aheadColours} colours over ${s.prediction} hops`
		);
		check(
			/^\d+ s (lost|gained|on usual)$/.test(s.delta?.v ?? '') &&
				/^\d+:\d\d · usual \d+:\d\d · \d+\.\d km, \d+ % priced$/.test(s.delta?.s ?? '') &&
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

	for (const stop of STOPS) {
		const dev = devices.find((d) => d.id === stop.deviceId);
		if (!dev) continue;
		const tag = `device ${stop.deviceId}, ${stop.name}`;
		const fixes = ui.recordedDrive(dev.serverId, stop.deviceId, stop.from, stop.to);
		if (!check(fixes.length > 100, `${tag}: recorded fixes`, `${fixes.length}`)) continue;
		await page.goto(
			`${base}/insights/live-delta?device=${encodeURIComponent(`${dev.serverId}:${dev.id}`)}`,
			{ waitUntil: 'networkidle2', timeout: 60000 }
		);
		await page.waitForSelector('[data-testid="live-delta"]', { timeout: 30000 });
		let rest = fixes;
		if (stop.movingAt) {
			const cut = Date.parse(stop.movingAt);
			const head = fixes.filter((f) => Date.parse(f.fixTime) <= cut);
			rest = fixes.slice(head.length);
			await ui.feedLive(page, head, { speedup: STOP_SPEEDUP });
			await ui.sleep(3000);
			const m = await page.evaluate(readState);
			console.log(`     on the way: ${m.delta?.v ?? '-'} | ${m.delta?.s ?? '-'}`);
			check(
				!m.state && /^\d+ s (lost|gained|on usual)$/.test(m.delta?.v ?? '') && m.prediction > 2,
				`${tag}: on the train it is travel, with a delta and a predicted path`,
				`${m.delta?.v} | ${m.delta?.s}`
			);
		}
		await ui.feedLive(page, rest, { speedup: STOP_SPEEDUP });
		await ui.sleep(3000);
		const s = await page.evaluate(readState);
		for (const k of ['state', 'speed', 'delta', 'arrival', 'accel', 'pace'])
			console.log(`     ${k.padEnd(7)} ${s[k]?.v ?? '-'}  |  ${s[k]?.s ?? '-'}`);
		console.log(`     status  ${s.status}`);
		check(
			(stop.movingAt ? /^since \d\d:\d\d:\d\d$/ : /^\d+\+ min$/).test(s.state?.v ?? ''),
			`${tag}: standing reads "Not moving" since when`,
			`${s.state?.v} | ${s.state?.s}`
		);
		check(
			stop.movingAt
				? /^last travel \d+ s (lost|gained|on usual) over \d+\.\d km, \d+ % priced$/.test(s.state?.s ?? '')
				: /^no travel in the last \d+ min$/.test(s.state?.s ?? ''),
			`${tag}: ${stop.movingAt ? "the last travel's own delta" : 'no travel to report'}`,
			s.state?.s
		);
		check(
			!s.delta && !s.arrival && !s.accel && !s.pace && s.prediction === 0 && !s.chart.proj,
			`${tag}: no delta, projection, predicted path or acceleration verdict`,
			JSON.stringify({ delta: s.delta, arrival: s.arrival, accel: s.accel, ahead: s.prediction })
		);
		if (process.env.KM_SHOT) {
			const path = `${process.env.KM_SHOT}-device${stop.deviceId}-${stop.name.replace(/\W+/g, '_')}.png`;
			await page.screenshot({ path });
			console.log(`     screenshot ${path}`);
		}
	}

	{
		const dev = devices.find((d) => d.id === BACKTRACK.deviceId);
		const tag = `device ${BACKTRACK.deviceId}, out and back on one road`;
		if (check(!!dev, `${tag}: visible to the session`)) {
			const fixes = ui.recordedDrive(dev.serverId, BACKTRACK.deviceId, BACKTRACK.from, BACKTRACK.marks.at(-1));
			check(fixes.length > 500, `${tag}: recorded fixes`, `${fixes.length}`);
			await page.goto(
				`${base}/insights/live-delta?device=${encodeURIComponent(`${dev.serverId}:${dev.id}`)}`,
				{ waitUntil: 'networkidle2', timeout: 60000 }
			);
			await page.waitForSelector('[data-testid="live-delta"]', { timeout: 30000 });
			let fed = 0;
			for (const mark of BACKTRACK.marks) {
				const upTo = fixes.filter((f) => Date.parse(f.fixTime) <= Date.parse(mark)).length;
				await ui.feedLive(page, fixes.slice(fed, upTo), { speedup: STOP_SPEEDUP });
				fed = upTo;
				await ui.sleep(3000);
				const s = await page.evaluate(readState);
				const m = /^(\d+:\d\d) · usual (\d+:\d\d) · (\d+\.\d) km/.exec(s.delta?.s ?? '');
				const lastT = Date.parse(fixes[fed - 1].fixTime);
				const elapsed = s.start !== null ? (lastT - s.start) / 1000 : null;
				const at = mark.slice(11, 19);
				console.log(
					`     ${at}: ${s.delta?.v ?? '-'} | ${s.delta?.s ?? '-'} | since ${s.start ? new Date(s.start).toISOString().slice(11, 19) : '-'} (${elapsed} s) | ${s.arrival?.s ?? '-'}`
				);
				check(
					!!m && elapsed !== null && secs(m[1]) <= elapsed + 1,
					`${tag} at ${at}: this drive's seconds are within the time since setting off`,
					m ? `this drive ${secs(m[1])} s, elapsed ${elapsed} s` : String(s.delta?.s)
				);
				check(
					!!m && Math.abs(secs(m[1]) - secs(m[2])) <= 0.5 * secs(m[2]),
					`${tag} at ${at}: the delta is within half the usual time`,
					m ? `this drive ${m[1]}, usual ${m[2]}, ${m[3]} km` : String(s.delta?.s)
				);
			}
		}
	}
});
