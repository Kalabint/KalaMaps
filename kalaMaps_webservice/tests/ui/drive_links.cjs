#!/usr/bin/env node
// One drive, every page: Drives opens it from the URL, its links land on
// /map, Replay and Route analysis on the same drive, and the card on /map links
// back; Replay's own drive list loads it from a row. Runs for the phone
// and a car, desktop viewport.
// Usage: node tests/ui/drive_links.cjs [base]
const ui = require('./harness.cjs');

/** The open row's "08:12–09:27" label, or null. */
const openRow = (page) =>
	page.evaluate(() => document.querySelector('.row.open .when')?.textContent?.trim() ?? null);
/** "08:12–09:27" for a drive, in the browser's locale, as the row writes it. */
const rowLabel = (page, d) =>
	page.evaluate((a, b) => {
		const c = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
		return `${c(a)}–${c(b)}`;
	}, d.startedAt, d.endedAt);
const query = (page) => page.evaluate(() => Object.fromEntries(new URLSearchParams(location.search)));
/** Click the strip entry for `view` (its path) inside `scope` and wait for `path`. */
async function follow(page, scope, view, path) {
	const clicked = await page.evaluate(
		(scope, view) => {
			const a = document.querySelector(`${scope} .trip-links a[data-view="${view}"]`);
			a?.click();
			return !!a;
		},
		scope,
		view
	);
	if (!clicked) throw new Error(`no "${view}" link in ${scope}`);
	await page.waitForFunction((p) => location.pathname === p, { timeout: 30000 }, path);
}

/**
 * The loaded trip's whole track lies inside the map: a round trip's first and
 * last fix sit metres apart, so a fit from those two alone fails this.
 */
async function framesWholeTrip(page, check, tag, d) {
	await ui.cameraSettled(page);
	const whole = await ui.tripEnds(page, d);
	if (!check(!!whole, `${tag}: the trip resolves through /extent`)) return;
	const box = await page.evaluate((pts) => {
		const m = window.__kalaMap;
		const c = m.getContainer().getBoundingClientRect();
		const xy = pts.map((p) => m.project([p.lng, p.lat]));
		return {
			w: c.width,
			h: c.height,
			x0: Math.min(...xy.map((q) => q.x)),
			x1: Math.max(...xy.map((q) => q.x)),
			y0: Math.min(...xy.map((q) => q.y)),
			y1: Math.max(...xy.map((q) => q.y))
		};
	}, whole.points);
	check(
		box.x0 >= 0 && box.x1 <= box.w && box.y0 >= 0 && box.y1 <= box.h,
		`${tag} frames the whole trip`,
		`track x ${Math.round(box.x0)}..${Math.round(box.x1)}, y ${Math.round(box.y0)}..${Math.round(box.y1)}, map ${Math.round(box.w)}x${Math.round(box.h)}`
	);
}

ui.run(async ({ page, check, base }) => {
	for (const id of ui.DEVICE_IDS) {
		const d = await ui.newestDrive(page, id);
		if (!check(!!d, `device ${id}: a drive of 24 h or less in its last active week`)) continue;
		const label = await rowLabel(page, d.drive);
		const iso = { from: new Date(d.drive.startedAt).toISOString(), to: new Date(d.drive.endedAt).toISOString() };
		const tag = `device ${id} ${label}`;
		try {
			// The list opened on the drive.
			await page.goto(`${base}/statistics/drives?${ui.tripQuery(d)}`, { waitUntil: 'networkidle2' });
			await page.waitForSelector('.row.open', { timeout: 30000 });
			check((await openRow(page)) === label, `${tag}: Drives with device, from, to shows the row open`);

			// Map: the three keys, the card, the trip in view.
			await follow(page, '.detail', '/map', '/map');
			const q = await query(page);
			check(
				q.device === d.key && q.from === iso.from && q.to === iso.to,
				`${tag}: Map link lands on /map with device, from, to`
			);
			await page.waitForSelector('.pr-panel .pr-grid, .pr-panel .pr-line', { timeout: 30000 });
			check(true, `${tag}: the trip card is shown`);
			await ui.cameraSettled(page);
			// The drive's chart is Route analysis's (route_analysis_drive.cjs), not /map's.
			check(
				!(await page.evaluate(() => !!document.querySelector('.map-dock'))),
				`${tag}: /map shows no band under the map`
			);
			const ends = await ui.tripEnds(page, d);
			if (check(!!ends, `${tag}: the trip resolves through /extent`)) {
				const p = await ui.project(page, ends.first, ends.last);
				const inside = ([x, y]) => x >= 0 && x <= p.w && y >= 0 && y <= p.h;
				const side = await page.evaluate(
					() => document.querySelector('.sidebar.panel-open')?.getBoundingClientRect().right ?? 0
				);
				check(
					inside(p.a) && inside(p.b),
					`${tag}: the trip's first and last point project inside the map`,
					`first ${p.a.map(Math.round)}, last ${p.b.map(Math.round)}, map ${Math.round(p.w)}x${Math.round(p.h)}, open side panel to x ${Math.round(side)}`
				);
			}
			const strip = await page.evaluate(() =>
				[...document.querySelectorAll('.pr-panel .trip-links [data-view]')].map(
					(e) => e.getAttribute('data-view') + (e.getAttribute('aria-current') ? '*' : '')
				)
			);
			check(
				strip.join(',') === '/map*,/statistics/drives,/trip-replay,/statistics/route-analysis',
				`${tag}: the card's strip lists all four views, /map active`,
				strip.join(', ')
			);

			// Back to the list from the card.
			await follow(page, '.pr-panel', '/statistics/drives', '/statistics/drives');
			await page.waitForSelector('.row.open', { timeout: 30000 });
			check((await openRow(page)) === label, `${tag}: the card's Drives link opens the same row`);

			await page.reload({ waitUntil: 'networkidle2' });
			await page.waitForSelector('.row.open', { timeout: 30000 });
			check((await openRow(page)) === label, `${tag}: a reload keeps the row open`);

			await page.click('.row.open');
			await ui.sleep(300);
			const closed = await query(page);
			check(
				closed.device === d.key && !('from' in closed) && !('to' in closed),
				`${tag}: closing the row drops from and to and keeps device`,
				new URLSearchParams(closed).toString()
			);

			// Replay: exactly the row's window, loaded.
			await page.goto(`${base}/statistics/drives?${ui.tripQuery(d)}`, { waitUntil: 'networkidle2' });
			await page.waitForSelector('.row.open', { timeout: 30000 });
			await follow(page, '.detail', '/trip-replay', '/trip-replay');
			await page.waitForSelector('.stats-row', { timeout: 30000 });
			const rq = await query(page);
			check(
				rq.device === d.key && rq.from === iso.from && rq.to === iso.to,
				`${tag}: Replay loads the drive's window`,
				`${rq.from} .. ${rq.to}`
			);

			// Replay frames the whole trip: a round trip's first and last fix sit metres
			// apart, so the fit must come from more than those two.
			await page.goto(`${base}/trip-replay?${ui.tripQuery(d)}`, { waitUntil: 'networkidle2' });
			await page.waitForSelector('.stats-row', { timeout: 30000 });
			await framesWholeTrip(page, check, `${tag}: Replay`, d);
			await page.waitForSelector('.drive-list .row', { timeout: 30000 });
			check((await openRow(page)) === label, `${tag}: Replay's list marks the linked drive`);

			// Replay's own list: the device's newest drive is a row, hovering it asks
			// for nothing, clicking it loads exactly its window and marks it.
			await page.goto(`${base}/trip-replay?device=${encodeURIComponent(d.key)}`, {
				waitUntil: 'networkidle2'
			});
			await page.waitForSelector('.drive-list .row', { timeout: 30000 });
			const rows = await page.$$('.drive-list .row');
			const labels = await page.evaluate(() =>
				[...document.querySelectorAll('.drive-list .row .when')].map((e) => e.textContent.trim())
			);
			const at = labels.indexOf(label);
			if (check(at >= 0, `${tag}: Replay's list shows the newest drive`, `row ${at + 1} of ${labels.length}`)) {
				const sent = [];
				const onRequest = (r) => sent.push(r.url());
				page.on('request', onRequest);
				await rows[at].hover();
				await ui.sleep(800);
				page.off('request', onRequest);
				check(sent.length === 0, `${tag}: hovering a row requests nothing`, sent.join(', '));

				await rows[at].click();
				await page.waitForFunction(
					(from) => new URLSearchParams(location.search).get('from') === from,
					{ timeout: 30000 },
					iso.from
				);
				await page.waitForSelector('.stats-row', { timeout: 30000 });
				const lq = await query(page);
				const pts = await page.evaluate(() =>
					Number(document.querySelector('.stats-row .stat-val')?.textContent?.replace(/\D/g, ''))
				);
				check(
					lq.device === d.key && lq.from === iso.from && lq.to === iso.to && pts > 1,
					`${tag}: a row click loads the drive's window`,
					`${lq.from} .. ${lq.to}, ${pts} pts`
				);
				check((await openRow(page)) === label, `${tag}: the loaded drive's row is marked`);
				// The range line names the drive's days; expanded, the pickers hold its exact minutes.
				const want = await page.evaluate(
					(a, b) => {
						const f = (ms) => {
							const x = new Date(ms);
							return [
								`${pad(x.getDate())}.${pad(x.getMonth() + 1)}.${x.getFullYear()}`,
								`${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ${pad(x.getHours())}:${pad(x.getMinutes())}`
							];
						};
						function pad(n) {
							return String(n).padStart(2, '0');
						}
						const [da, ta] = f(a);
						const [db, tb] = f(b);
						document.querySelector('.tr-range')?.click();
						return new Promise((res) =>
							setTimeout(
								() =>
									res({
										line: document.querySelector('.tr-range')?.textContent?.replace(/\s+/g, ' '),
										days: `${da} – ${db}`,
										inputs: [...document.querySelectorAll('.tr-panel input')].map((i) => i.value),
										times: [ta, tb]
									}),
								300
							)
						);
					},
					d.drive.startedAt,
					d.drive.endedAt
				);
				check(
					want.line?.includes(want.days) && want.inputs[0] === want.times[0] && want.inputs[1] === want.times[1],
					`${tag}: Replay's range line and pickers show the drive's window`,
					`${want.line} | ${want.inputs.join(' .. ')}`
				);
				await framesWholeTrip(page, check, `${tag}: Replay from its list`, d);
			}

			// Route analysis: the trip around the drive's midpoint.
			await page.goto(`${base}/statistics/drives?${ui.tripQuery(d)}`, { waitUntil: 'networkidle2' });
			await page.waitForSelector('.row.open', { timeout: 30000 });
			await follow(page, '.detail', '/statistics/route-analysis', '/statistics/route-analysis');
			await page.waitForSelector('.pr-panel .trip-links', { timeout: 30000 });
			await ui.sleep(300); // the page writes the trip it loaded into the URL a microtask later
			const aq = await query(page);
			const mid = (d.drive.startedAt + d.drive.endedAt) / 2;
			check(
				aq.device === d.key && Date.parse(aq.from) <= mid && mid <= Date.parse(aq.to),
				`${tag}: Route analysis opens the trip holding the drive's midpoint`,
				`${aq.from} .. ${aq.to}`
			);
		} catch (e) {
			check(false, `${tag}: stopped`, e instanceof Error ? e.message : String(e));
		}
	}
});
