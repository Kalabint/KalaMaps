#!/usr/bin/env node
// One drive, every page: Drives opens it from the URL, its links land on
// /map, Replay and Route analysis on the same drive, and the card on /map links
// back; Replay's own drive list loads it from a row, its steps fold to their
// lines, and with both devices ticked a drive loads for its own device. Runs for
// a phone and a car, desktop viewport.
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
const DAY = 86_400_000;
/** Replay's loaded point count (the first stat). */
const points = (page) =>
	page.evaluate(() => Number(document.querySelector('.stats-row .stat-val')?.textContent?.replace(/\D/g, '')));
/** TrackRange's line, its dates between the two icons' names. */
const rangeLine = (page) =>
	page.evaluate(() => document.querySelector('.tr-dates .fold-line')?.textContent?.replace(/\s+/g, ' ').trim());
/** ISO times as the expanded pickers write them, "YYYY-MM-DD HH:MM" local. Runs in the page. */
function localMinutes(...isos) {
	const pad = (n) => String(n).padStart(2, '0');
	return isos.map((s) => {
		const x = new Date(s);
		return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ${pad(x.getHours())}:${pad(x.getMinutes())}`;
	});
}
/** A Replay step's line: '.device-panel' or '.drives-step'; null when the step has none. */
const stepLine = (page, step) =>
	page.evaluate(
		(step) => document.querySelector(`${step} .fold-line .fl-text`)?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
		step
	);
/** Whether any device row is on screen (a folded step hides them). */
const rowsShown = (page) =>
	page.evaluate(() => [...document.querySelectorAll('.device-item')].some((r) => r.offsetParent !== null));
/** Opens a folded Replay step by its line (a no-op when it is open). */
async function openStep(page, step) {
	if ((await page.$eval(`${step} .fold-line`, (b) => b.getAttribute('aria-expanded'))) === 'true') return;
	await page.click(`${step} .fold-line`);
	await ui.sleep(300);
}
/**
 * In the page: the number of Replay's newest load, from its 'full-route-<n>'
 * layer in the map's deck overlay (each load's layers carry its number); 0 with none.
 */
function routeN() {
	const deck = window.__kalaMap._controls.find((c) => c._deck)?._deck;
	const ns = (deck?.props.layers ?? []).map((l) => /^full-route-(\d+)$/.exec(l?.id ?? '')?.[1]).filter(Boolean).map(Number);
	return ns.length ? Math.max(...ns) : 0;
}
/**
 * How many of Replay's track segments get each alpha from its colour accessor
 * (the newest load's 'full-route-<n>' layer): what the layer is told to draw,
 * not sampled pixels. All 180 is the whole track at full strength; 50 is the
 * part ahead of the playhead, dimmed.
 */
const trackAlphas = async (page) =>
	page.evaluate((id) => {
		const deck = window.__kalaMap._controls.find((c) => c._deck)?._deck;
		const layer = deck?.props.layers.flat(Infinity).find((l) => l?.id === id);
		if (!layer) return null;
		const n = {};
		for (const seg of layer.props.data) {
			const a = layer.props.getColor(seg)[3];
			n[a] = (n[a] ?? 0) + 1;
		}
		return n;
	}, `full-route-${await page.evaluate(routeN)}`);
/**
 * Clicks the track at `xy` and reads its alphas. deck.gl picks inside its
 * pointerdown handler and drops a click whose handlers run further apart than
 * its tap limit (DeckGLOverlay), which a loaded machine's GPU readback can
 * reach. Such a click is sent again; one handled in time that does not dim is
 * not. `held` is that handler gap per click, in ms.
 */
async function clickTrack(page, xy, dimmed) {
	await page.evaluate(() => {
		const at = (window.__click = {});
		for (const e of ['pointerdown', 'pointerup'])
			window.addEventListener(e, () => (at[e] = performance.now()), true);
	});
	const held = [];
	let clicked;
	do {
		await page.mouse.click(xy[0], xy[1]);
		await ui.sleep(600);
		held.push(
			await page.evaluate(() => Math.round(window.__click.pointerup - window.__click.pointerdown))
		);
		clicked = await trackAlphas(page);
		// 500 ms: under the page's tap limit, so a click that fast was not dropped for its length.
	} while (!dimmed(clicked) && held.at(-1) > 500 && held.length < 5);
	return { clicked, held };
}
/** The smallest TrackRange preset whose range holds `startedAt`. */
function presetFor(startedAt) {
	const age = Date.now() - startedAt;
	return age < 7 * DAY ? ['7 days', 7] : age < 30 * DAY ? ['Month', 30] : ['All', null];
}
/** The expanded TrackRange's two picker values; folds it again. */
async function pickers(page) {
	await page.click('.tr-dates .fold-line');
	await ui.sleep(300);
	const v = await page.evaluate(() => [...document.querySelectorAll('.tr-panel input')].map((i) => i.value));
	await page.click('.tr-dates .fold-line');
	await ui.sleep(200);
	return v;
}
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
 * The loaded drive's whole track lies inside the map: a round trip's first and
 * last fix sit metres apart, so a fit from those two alone fails this. Replay
 * frames with a margin (FRAME_MARGIN 0.2 of the span each side, inside the
 * ViewportManager's 60 px padding): on the axis the track fills most, the gap
 * beside it is over 60 px + 10 % of its span, where a plain fit leaves 60 px.
 */
async function framesWholeTrip(page, check, tag, d) {
	await ui.cameraSettled(page);
	const track = await ui.api(
		page,
		`/api/trip-replay/${d.deviceId}?${new URLSearchParams({
			from: new Date(d.drive.startedAt).toISOString(),
			to: new Date(d.drive.endedAt).toISOString(),
			zoom: '24',
			server: d.serverId
		})}`
	);
	const whole = { points: track.positions ?? [] };
	if (!check(whole.points.length > 1, `${tag}: the drive has a track`)) return;
	const box = await page.evaluate((pts) => {
		const m = window.__kalaMap;
		const c = m.getContainer().getBoundingClientRect();
		const xy = pts.map((p) => m.project([p.lng, p.lat]));
		// Desktop: the open sidebar column floats over the left of the map.
		const side = document.querySelector('.sidebar')?.getBoundingClientRect();
		return {
			left: side && side.width < c.width / 2 ? Math.max(0, side.right - c.left) : 0,
			w: c.width,
			h: c.height,
			x0: Math.min(...xy.map((q) => q.x)),
			x1: Math.max(...xy.map((q) => q.x)),
			y0: Math.min(...xy.map((q) => q.y)),
			y1: Math.max(...xy.map((q) => q.y))
		};
	}, whole.points);
	check(
		box.x0 >= box.left && box.x1 <= box.w && box.y0 >= 0 && box.y1 <= box.h,
		`${tag} frames the whole trip`,
		`track x ${Math.round(box.x0)}..${Math.round(box.x1)}, y ${Math.round(box.y0)}..${Math.round(box.y1)}, map ${Math.round(box.w)}x${Math.round(box.h)}, sidebar to ${Math.round(box.left)}`
	);
	const sx = box.x1 - box.x0;
	const sy = box.y1 - box.y0;
	const [axis, gap, span] =
		sx / box.w >= sy / box.h
			? ['x', Math.min(box.x0 - box.left, box.w - box.x1), sx]
			: ['y', Math.min(box.y0, box.h - box.y1), sy];
	check(
		gap >= 60 + 0.1 * span,
		`${tag} leaves a margin around the trip`,
		`${axis}: ${Math.round(gap)} px beside a ${Math.round(span)} px track`
	);
}

ui.run(async ({ page, check, base }) => {
	for (const id of ui.DEVICE_IDS) {
		const d = await ui.newestDrive(page, id);
		if (!check(!!d, `device ${id}: a drive of 24 h or less in its last active week`)) continue;
		const label = await rowLabel(page, d.drive);
		const iso = { from: new Date(d.drive.startedAt).toISOString(), to: new Date(d.drive.endedAt).toISOString() };
		const tag = `device ${id} ${label}`;
		const devName = (await ui.api(page, '/api/devices')).find((x) => x.id === id)?.name;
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
				// The fit waits for the canvas to hold its size over two frames, and a long
				// task after the trip loads (measured 2-2.5 s) holds those frames while the
				// camera is idle: a settled camera can be the one before the fit. Look until
				// it is there.
				let p;
				const inside = ([x, y]) => x >= 0 && x <= p.w && y >= 0 && y <= p.h;
				for (let i = 0; i < 20; i++) {
					p = await ui.project(page, ends.first, ends.last);
					if (inside(p.a) && inside(p.b)) break;
					await ui.sleep(500);
					await ui.cameraSettled(page);
				}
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

			// A drag while the linked trip loads: the framing yields, the camera stays
			// where the drag left it. The trip's track request is held until the drag
			// is done, so the drag lands between the link opening and the fit.
			await page.goto(`${base}/statistics/drives?${ui.tripQuery(d)}`, { waitUntil: 'networkidle2' });
			await page.waitForSelector('.row.open', { timeout: 30000 });
			const held = [];
			const hold = (req) => {
				if (req.isInterceptResolutionHandled()) return;
				if (new URL(req.url()).pathname === `/api/trip-replay/${d.deviceId}`) held.push(req);
				else req.continue();
			};
			await page.setRequestInterception(true);
			page.on('request', hold);
			try {
				await follow(page, '.detail', '/map', '/map');
				// The style does not finish loading while a source waits on the held track;
				// the map takes gestures from construction (the ViewportManager with it).
				await ui.cameraSettled(page);
				const centre = () =>
					page.evaluate(() => {
						const m = window.__kalaMap;
						return { ...m.getCenter(), zoom: m.getZoom() };
					});
				/** Screen px between two camera centres, in the current camera. */
				const px = (a, b) =>
					page.evaluate(
						(a, b) => {
							const m = window.__kalaMap;
							const pa = m.project([a.lng, a.lat]);
							const pb = m.project([b.lng, b.lat]);
							return Math.hypot(pa.x - pb.x, pa.y - pb.y);
						},
						a,
						b
					);
				const opened = await centre();
				const r = await page.evaluate(() => window.__kalaMap.getContainer().getBoundingClientRect().toJSON());
				const x0 = r.left + r.width * 0.75;
				const y0 = r.top + r.height * 0.5;
				// A press in the first moments can come before the map's load, whose resizes
				// (MapShell's on load, /map's 100 ms later) call MapLibre's stop() and reset
				// the pressed gesture: no dragstart, the map does not move. Drag again until
				// it moves.
				let dragged = opened;
				let drag = 0;
				let tries = 0;
				for (; tries < 5 && drag <= 50; tries++) {
					await page.mouse.move(x0, y0);
					await page.mouse.down();
					for (let k = 1; k <= 10; k++) await page.mouse.move(x0 - 20 * k, y0 + 10 * k);
					await page.mouse.up();
					await ui.cameraSettled(page);
					dragged = await centre();
					drag = await px(opened, dragged);
				}
				const waiting = held.length;
				held.splice(0).forEach((q) => q.continue());
				page.off('request', hold);
				await page.waitForSelector('.pr-panel .pr-grid, .pr-panel .pr-line', { timeout: 30000 });
				await ui.sleep(3000);
				await ui.cameraSettled(page);
				const after = await centre();
				const moved = await px(dragged, after);
				check(
					waiting > 0 && drag > 50 && moved <= 3 && Math.abs(after.zoom - dragged.zoom) < 0.01,
					`${tag}: a drag while the trip loads keeps the camera (the framing yields)`,
					`${waiting} track request held, drag moved ${Math.round(drag)} px (${tries} ${tries === 1 ? 'try' : 'tries'}); after the trip loaded the centre moved ${Math.round(moved)} px, zoom ${dragged.zoom.toFixed(2)} -> ${after.zoom.toFixed(2)}`
				);
			} finally {
				held.splice(0).forEach((q) => q.continue());
				page.off('request', hold);
				await page.setRequestInterception(false);
			}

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
			const linkedLine = await stepLine(page, '.drives-step');
			check(
				(await stepLine(page, '.device-panel')) === devName &&
					linkedLine?.startsWith('drive ') &&
					linkedLine.includes(label),
				`${tag}: Replay folds the devices and the drives to their lines`,
				`${await stepLine(page, '.device-panel')} | ${linkedLine}`
			);
			await openStep(page, '.drives-step');
			await page.waitForSelector('.drive-list .row', { timeout: 30000 });
			check((await openRow(page)) === label, `${tag}: Replay's list marks the linked drive`);
			const linkedRows = await page.evaluate(() => document.querySelectorAll('.drive-list .row').length);
			check(linkedRows === 1, `${tag}: the list holds only the linked window's drive`, `${linkedRows} rows`);

			// Replay's own flow: the range, then the device; its drives list only
			// inside the range; Load Trip loads the range as it stands; a row click
			// loads its drive, hovering one asks for nothing.
			const asked = [];
			const onDrives = async (r) => {
				const u = new URL(r.url());
				if (u.pathname !== '/api/drives' || !r.ok()) return;
				const body = await r.json().catch(() => null);
				if (!body) return;
				const from = Date.parse(u.searchParams.get('from'));
				const to = Date.parse(u.searchParams.get('to'));
				asked.push({ from, to, starts: body.drives.map((x) => x.startedAt) });
			};
			/** Every window the list asked for, and every drive it got, lies in [lo, hi). */
			const inRange = (lo, hi) =>
				asked.length > 0 &&
				asked.every((a) => a.from >= lo && a.to <= hi && a.starts.every((s) => s >= lo && s < hi));
			const askedText = () =>
				asked
					.map((a) => `${new Date(a.from).toISOString()}..${new Date(a.to).toISOString()} (${a.starts.length})`)
					.join(', ');
			const selected = () =>
				page.evaluate(() =>
					[...document.querySelectorAll('.device-item.selected .device-name')].map((e) => e.textContent.trim())
				);
			page.on('response', onDrives);
			try {
				await page.goto(`${base}/trip-replay?device=${encodeURIComponent(d.key)}`, {
					waitUntil: 'networkidle2'
				});
				await page.waitForSelector('.drive-list .card-head', { timeout: 30000 });
				await ui.sleep(500);
				check(
					(await stepLine(page, '.device-panel')) === devName && !(await rowsShown(page)),
					`${tag}: Replay opens on the URL's device, its step folded to its name`,
					await stepLine(page, '.device-panel')
				);
				await openStep(page, '.device-panel');
				const sel = await selected();
				check(
					sel.length === 1 && sel[0] === devName,
					`${tag}: the opened device step has the one row selected`,
					sel.join(', ')
				);
				// Today, the page's opening range: 00:00 local until the page opened.
				const midnight = await page.evaluate(() => new Date(new Date().setHours(0, 0, 0, 0)).getTime());
				check(
					asked.length === 0 || inRange(midnight, Date.now()),
					`${tag}: on Today the list asks only for today's drives`,
					askedText() || 'no active day today'
				);

				// One device at a time: a click on another row picks it alone.
				const other = await page.evaluate((mine) => {
					const row = [...document.querySelectorAll('.device-item:not(.coverage-off)')].find(
						(r) => r.querySelector('.device-name')?.textContent.trim() !== mine
					);
					row?.click();
					return row?.querySelector('.device-name')?.textContent.trim() ?? null;
				}, devName);
				if (other) {
					await ui.sleep(300);
					check(
						(await stepLine(page, '.device-panel')) === other && !(await rowsShown(page)),
						`${tag}: a click on another device row picks it and folds the step to its name`,
						await stepLine(page, '.device-panel')
					);
					await openStep(page, '.device-panel');
					const now = await selected();
					check(
						now.length === 1 && now[0] === other,
						`${tag}: that device alone is selected`,
						now.join(', ')
					);
					await page.evaluate((mine) => {
						[...document.querySelectorAll('.device-item')]
							.find((r) => r.querySelector('.device-name')?.textContent.trim() === mine)
							?.click();
					}, devName);
					await ui.sleep(300);
					await openStep(page, '.device-panel');
					check(
						(await selected()).join() === devName,
						`${tag}: a click back selects the drive's device again`
					);
				}

				// The smallest preset that holds the drive.
				const [preset, days] = presetFor(d.drive.startedAt);
				await page.waitForSelector('.drive-list .card-head', { timeout: 30000 });
				await ui.sleep(500);
				asked.length = 0;
				const clickedAt = Date.now();
				await page.evaluate((p) => {
					[...document.querySelectorAll('.tr-dates .km-bar button')].find((b) => b.textContent.trim() === p)?.click();
				}, preset);
				await page.waitForFunction(
					(l) => [...document.querySelectorAll('.drive-list .row .when')].some((e) => e.textContent.trim() === l),
					{ timeout: 30000 },
					label
				);
				await ui.sleep(500);
				check(
					inRange(days ? clickedAt - days * DAY - 2000 : 0, Date.now()),
					`${tag}: with ${preset}, the list asks for and shows only drives in the range`,
					askedText()
				);
				const labels = await page.evaluate(() =>
					[...document.querySelectorAll('.drive-list .row')].map((e) => e.querySelector('.when')?.textContent.trim() ?? '')
				);
				const at = labels.indexOf(label);
				check(at >= 0, `${tag}: Replay's list shows the newest drive`, `row ${at + 1} of ${labels.length}`);

				// Load Trip: the range as it stands, as the expanded pickers read it.
				const t0 = Date.now();
				await page.click('.load-btn');
				await page.waitForFunction(() => new URLSearchParams(location.search).has('from'), { timeout: 60000 });
				await page.waitForSelector('.stats-row', { timeout: 60000 });
				const loadMs = Date.now() - t0;
				const lq = await query(page);
				const picked = await pickers(page);
				const urlMin = await page.evaluate(localMinutes, lq.from, lq.to);
				const rangePts = await points(page);
				check(
					lq.device === d.key && urlMin[0] === picked[0] && urlMin[1] === picked[1] && rangePts > 1,
					`${tag}: Load Trip loads the range`,
					`${lq.from} .. ${lq.to} | pickers ${picked.join(' .. ')}, ${rangePts} pts in ${loadMs} ms`
				);
				check(
					(await stepLine(page, '.drives-step'))?.startsWith('whole range '),
					`${tag}: the drives fold to "whole range"`,
					await stepLine(page, '.drives-step')
				);
				for (const [ok, what, detail] of await ui.replayPanel(page, devName)) check(ok, `${tag}: ${what}`, detail);
				await openStep(page, '.drives-step');

				// A row: hovering asks for nothing; a click loads its drive and leaves the range and list.
				const line = await rangeLine(page);
				const rows = await page.$$('.drive-list .row');
				// Hover only after the page is quiet: the loaded range's map tiles and its
				// level-of-detail window requests belong to the step before, not the hover.
				let lastReq = Date.now();
				const touch = () => (lastReq = Date.now());
				page.on('request', touch);
				for (const t0q = Date.now(); Date.now() - lastReq < 2000 && Date.now() - t0q < 40000; ) await ui.sleep(250);
				page.off('request', touch);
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
				const dq = await query(page);
				const pts = await points(page);
				check(
					dq.device === d.key && dq.from === iso.from && dq.to === iso.to && pts > 1,
					`${tag}: a row click loads the drive's window`,
					`${dq.from} .. ${dq.to}, ${pts} pts`
				);
				check(
					(await stepLine(page, '.drives-step'))?.includes(label),
					`${tag}: the summary line shows the loaded drive`,
					await stepLine(page, '.drives-step')
				);
				check(
					(await page.$eval('.drives-step .fold-line', (b) => b.getAttribute('aria-expanded'))) === 'true' &&
						(await page.$$('.drive-list .row')).length > 0,
					`${tag}: a drive click leaves the drive list open`
				);
				check((await openRow(page)) === label, `${tag}: the loaded drive's row is marked`);
				const after = await page.evaluate(() => document.querySelectorAll('.drive-list .row').length);
				check(
					(await rangeLine(page)) === line && after === labels.length,
					`${tag}: the range and the list stay as they were`,
					`${await rangeLine(page)}, ${after} rows`
				);
				await framesWholeTrip(page, check, `${tag}: Replay from its list`, d);

				// The loaded track draws whole at full strength; a click on it or Play dims
				// the part ahead of the playhead, and a new load undims it.
				const full = await trackAlphas(page);
				check(
					!!full && !full[50] && full[180] > 0,
					`${tag}: after a load the whole track is at full strength`,
					JSON.stringify(full)
				);
				const mid = await page.evaluate((id) => {
					const m = window.__kalaMap;
					const deck = m._controls.find((c) => c._deck)._deck;
					const segs = deck.props.layers.flat(Infinity).find((l) => l?.id === id).props.data;
					const p = segs[Math.floor(segs.length / 2)].path[0];
					const c = m.getContainer().getBoundingClientRect();
					const xy = m.project(p);
					return [c.left + xy.x, c.top + xy.y];
				}, `full-route-${await page.evaluate(routeN)}`);
				const dimmed = (a) => !!a && a[50] > 0 && a[180] > 0;
				const { clicked, held } = await clickTrack(page, mid, dimmed);
				check(
					dimmed(clicked),
					`${tag}: a click on the track dims the part ahead of it`,
					`${JSON.stringify(clicked)}, click held ${held.join(', ')} ms`
				);
				await openStep(page, '.drives-step');
				// The new load's track fades in as the old one fades out and goes.
				const n0 = await page.evaluate(routeN);
				await page.evaluate(ui.traceOpacity, [
					{ name: 'old', deck: `full-route-${n0}` },
					{ name: 'new', deck: `full-route-${n0 + 1}` }
				]);
				await (await page.$$('.drive-list .row'))[at].click();
				await page.waitForFunction(() => !document.querySelector('.load-btn')?.disabled, { timeout: 30000 });
				await page.waitForSelector('.dock .play-btn', { timeout: 30000 });
				// Until the new track is at full strength: a loaded machine draws a frame in 0.5 s or
				// more. A fade that never ends runs into the timeout and fails below.
				await page
					.waitForFunction(() => window.__trace.s.at(-1)?.[1].new === 1, { timeout: 30000 })
					.catch(() => {});
				const trace = await page.evaluate(() => window.__trace);
				// Its fade starts when the new load lands, after the request: only the steps and the end are checked.
				const old = ui.fadeOutOf(trace, 'old', 1);
				ui.fadeCheck(check, `${tag}: a new load fades the old track out, then it goes`, old, 400, 0);
				const rise = trace.s.map(([ms, v]) => [ms, v.new]).filter(([, v]) => v !== null && v !== undefined);
				const up = rise.every(([, v], i) => i === 0 || v >= rise[i - 1][1] - 1e-9);
				const text = rise.map(([ms, v]) => `${ms}:${(+v).toFixed(2)}`).join(' ');
				const whole = rise.length > 1 && rise[0][1] < 0.05 && rise.at(-1)[1] === 1 && up;
				// As fadeCheck: frames further apart than half the fade cannot show its steps.
				const gap = Math.max(0, ...rise.slice(1).map(([ms], i) => ms - rise[i][0]));
				const rises = `${tag}: the new load's track fades in`;
				if (whole && gap > 200)
					console.log(`skip ${rises}, its steps  (frames up to ${gap} ms apart, too far for a 400 ms fade; ${text})`);
				check(whole && (gap > 200 || rise.some(([, v]) => v > 0.05 && v < 0.95)), rises, text);
				const reloaded = await trackAlphas(page);
				check(
					!!reloaded && !reloaded[50],
					`${tag}: a new load draws the track whole again`,
					JSON.stringify(reloaded)
				);
				await page.click('.dock .play-btn');
				await ui.sleep(1500);
				await page.click('.dock .play-btn');
				const played = await trackAlphas(page);
				check(
					!!played && played[50] > 0,
					`${tag}: Play dims the part ahead of the playhead`,
					JSON.stringify(played)
				);

				// Both devices ticked: both lists, Load Trip off, a drive loads for its own device.
				const otherId = ui.DEVICE_IDS.find((x) => x !== id);
				const o = await ui.newestDrive(page, otherId);
				if (check(!!o, `${tag}: device ${otherId} has a drive to list beside it`)) {
					const oName = (await ui.api(page, '/api/devices')).find((x) => x.id === otherId)?.name;
					const oLabel = await rowLabel(page, o.drive);
					await openStep(page, '.device-panel');
					await page.evaluate((n) => {
						[...document.querySelectorAll('.device-item')]
							.find((r) => r.querySelector('.device-name')?.textContent.trim() === n)
							?.querySelector('input[type=checkbox]')
							?.click();
					}, oName);
					await ui.sleep(300);
					const [wide] = presetFor(Math.min(d.drive.startedAt, o.drive.startedAt));
					await page.evaluate((p) => {
						[...document.querySelectorAll('.tr-dates .km-bar button')].find((b) => b.textContent.trim() === p)?.click();
					}, wide);
					/** Each per-device list's device name and its rows' labels. */
					const lists = () =>
						page.evaluate(() =>
							[...document.querySelectorAll('.drive-list')].map((l) => ({
								name: l.querySelector('.card-head .dev')?.textContent.replace(/^\s*·\s*/, '').trim() ?? null,
								rows: [...l.querySelectorAll('.row .when')].map((e) => e.textContent.trim())
							}))
						);
					/** The merged list's rows: start, label, the device named on the row. */
					const merged = () =>
						page.evaluate(() =>
							[...document.querySelectorAll('.merged .row')].map((r) => ({
								start: Number(r.dataset.start),
								label: r.querySelector('.when').textContent.trim(),
								dev: r.querySelector('.tag')?.textContent.replace(/\s+/g, ' ').trim() ?? ''
							}))
						);
					const hasRow = (n, l) => (rs) => rs.some((r) => r.label === l && r.dev === n);
					// Both devices' newest drives show; the list holds back rows until the devices
					// that still have more have paged, so scrolling its end asks for them.
					const deadline = Date.now() + 60000;
					let ms = await merged();
					while (!(hasRow(devName, label)(ms) && hasRow(oName, oLabel)(ms)) && Date.now() < deadline) {
						await page.evaluate(() => document.querySelector('.merged .sentinel')?.scrollIntoView());
						await ui.sleep(500);
						ms = await merged();
					}
					check(
						(await stepLine(page, '.device-panel')) === '2 devices' &&
							hasRow(devName, label)(ms) &&
							hasRow(oName, oLabel)(ms),
						`${tag}: with ${oName} ticked too, the step reads "2 devices" and one list holds both devices' drives, each row naming its device`,
						`${await stepLine(page, '.device-panel')} | ${ms.length} rows`
					);
					check(
						ms.length > 1 && ms.every((r, i) => i === 0 || ms[i - 1].start >= r.start),
						`${tag}: the merged rows run newest first`,
						`${new Set(ms.map((r) => r.dev)).size} devices in ${ms.length} rows`
					);
					check(
						await page.evaluate(
							(n) => {
								const dot = [...document.querySelectorAll('.merged .row .tag')]
									.find((t) => t.textContent.includes(n))
									?.querySelector('.dot');
								return !!dot && getComputedStyle(dot).backgroundColor !== 'rgba(0, 0, 0, 0)';
							},
							oName
						),
						`${tag}: a row's device carries its colour dot`
					);
					const shown = (sel) => page.evaluate((s) => !!document.querySelector(s)?.offsetParent, sel);
					const byTime = (on) => page.evaluate((o) => [...document.querySelectorAll('.order button')].find((b) => b.textContent.trim() === o)?.click(), on);
					check(
						(await shown('.merged .row')) && !(await shown('.by-device')),
						`${tag}: by time is the default, the per-device lists not shown`
					);
					await byTime('By device');
					await ui.sleep(300);
					const ls = await lists();
					check(
						!(await shown('.merged .row')) &&
							ls.length === 2 &&
							ls.some((x) => x.name === devName && x.rows.includes(label)) &&
							ls.some((x) => x.name === oName && x.rows.includes(oLabel)),
						`${tag}: By device shows two lists, each naming its device`,
						ls.map((x) => `${x.name}: ${x.rows.length} rows`).join(', ')
					);
					await byTime('By time');
					await ui.sleep(300);
					check(
						(await shown('.merged .row')) && !(await shown('.by-device')),
						`${tag}: By time brings the merged list back`
					);
					const off = await page.evaluate(() => ({
						disabled: document.querySelector('.load-btn')?.disabled,
						hint: document.querySelector('.drives-step .hint')?.textContent.trim() ?? ''
					}));
					check(off.disabled === true && /one device/.test(off.hint), `${tag}: Load Trip is off with two devices`, off.hint);
					check(
						(await page.$('.drives-step .load-btn')) !== null && (await page.$('.dock .load-btn')) === null,
						`${tag}: Load Trip sits in the drives step, not the playback dock`
					);
					await page.evaluate(
						(n, l) => {
							[...document.querySelectorAll('.merged .row')]
								.find((r) => r.querySelector('.when').textContent.trim() === l && r.querySelector('.tag').textContent.includes(n))
								.click();
						},
						oName,
						oLabel
					);
					const oFrom = new Date(o.drive.startedAt).toISOString();
					await page.waitForFunction((f) => new URLSearchParams(location.search).get('from') === f, { timeout: 30000 }, oFrom);
					await page.waitForSelector('.stats-row', { timeout: 30000 });
					const oq = await query(page);
					const oPts = await points(page);
					const oLine = await stepLine(page, '.drives-step');
					check(
						oq.device === o.key && oq.to === new Date(o.drive.endedAt).toISOString() && oPts > 1 && oLine?.endsWith(`· ${oName}`),
						`${tag}: ${oName}'s drive loads for ${oName}`,
						`${oq.device} ${oq.from} .. ${oq.to}, ${oPts} pts | ${oLine}`
					);
				}
			} finally {
				page.off('response', onDrives);
			}

			// Route analysis: the trip around the drive's midpoint.
			await page.goto(`${base}/statistics/drives?${ui.tripQuery(d)}`, { waitUntil: 'networkidle2' });
			await page.waitForSelector('.row.open', { timeout: 30000 });
			await follow(page, '.detail', '/statistics/route-analysis', '/statistics/route-analysis');
			await page.waitForSelector('.pr-panel .trip-links', { timeout: 30000 });
			// The page writes the trip into the URL once it has loaded it.
			await page
				.waitForFunction(() => new URLSearchParams(location.search).has('from'), { timeout: 30000 })
				.catch(() => {});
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
