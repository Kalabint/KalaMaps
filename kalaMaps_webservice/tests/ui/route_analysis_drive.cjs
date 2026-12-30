#!/usr/bin/env node
// Route analysis on a drive: the band's Drive view (DriveChart) for a recorded
// trip with a value besides speed (engine, body or height), pressing on it follows that point on the map until a map drag (also with every frame over 0.5 s), and the
// map pointer near the trip line reads that point on the band's charts. Runs for
// a phone and a car,
// at a desktop and a phone viewport; the map-hover checks on desktop only, as a
// touch screen has no hover.
// Usage: node tests/ui/route_analysis_drive.cjs [base]
const ui = require('./harness.cjs');

const VIEWPORTS = [
	['desktop', { width: 1440, height: 900 }],
	['phone', { width: 390, height: 700, isMobile: true, hasTouch: true }]
];
/** DriveChart's side margins (ML, MR with speed marks), px: where its time axis starts and ends. */
const CHART_ML = 6;
const CHART_MR = 26;
/** The page's NEAR_LINE_PX: how near the line the map pointer has to come. */
const NEAR_PX = 16;
/** A loaded host's frame, ms: over the follow's 0.5 s resume gap. */
const SLOW_FRAME_MS = 600;

/** Clicks the band's view button labelled `text`. */
async function view(page, text) {
	const ok = await page.evaluate((text) => {
		const b = [...document.querySelectorAll('.map-dock .dock-bar button')].find(
			(e) => e.textContent.trim() === text
		);
		b?.click();
		return !!b;
	}, text);
	if (!ok) throw new Error(`no "${text}" button in the band`);
}

/** The part of the drive chart's SVG in view (the band scrolls; the phone's card shares it). */
const chartBox = (page) =>
	page.$eval('.map-dock .dc svg', (s) => {
		const r = s.getBoundingClientRect();
		const v = s.closest('.drive-rows').getBoundingClientRect();
		const top = Math.max(r.top, v.top);
		const bottom = Math.min(r.bottom, v.bottom);
		return { left: r.left, width: r.width, y: (top + bottom) / 2 };
	});

/** The drive chart's readout: its clock label and the instant its cursor line marks. */
async function readout(page, series) {
	const r = await page.evaluate(() => ({
		clock: document.querySelector('.map-dock .dc .time-axis text.now')?.textContent,
		x1: Number(document.querySelector('.map-dock .dc line.cursor')?.getAttribute('x1'))
	}));
	const box = await chartBox(page);
	const t = series.t;
	const ms = t[0] + ((r.x1 - CHART_ML) / (box.width - CHART_ML - CHART_MR)) * (t[t.length - 1] - t[0]);
	return { clock: r.clock ?? null, ms: Number.isFinite(ms) ? ms : null };
}

/** A press by mouse, or by finger on a phone. */
async function press(page, selector, phone) {
	const at = await page.$eval(selector, (e) => {
		e.scrollIntoView({ block: 'nearest' });
		const r = e.getBoundingClientRect();
		return { x: r.left + Math.min(14, r.width / 2), y: r.top + r.height / 2 };
	});
	if (phone) await page.touchscreen.tap(at.x, at.y);
	else await page.mouse.click(at.x, at.y);
	await ui.sleep(500);
}

/** The drive chart as drawn: its rows' names, its height and its value axis. */
const drawnRows = (page) =>
	page.evaluate(() => {
		const svg = document.querySelector('.map-dock .dc svg.chart');
		return {
			names: [...svg.querySelectorAll('text.lab')].map((t) =>
				t.childNodes[0].textContent.trim()
			),
			height: svg.getBoundingClientRect().height,
			box: svg.closest('.drive-rows').clientHeight,
			ticks: svg.querySelectorAll('text.value').length,
			place: document.querySelector('.map-dock .drive-nav .place')?.textContent ?? null
		};
	});

/**
 * A row's name opens that value alone over the box, with a value axis; the next
 * one by key, or by button on a phone; "All values" or Escape brings them back.
 */
async function largeValueCheck(page, labels, phone, tag, check) {
	await press(page, '.map-dock .dc g.name text', phone);
	const one = await drawnRows(page);
	check(
		one.names.join() === labels[0] &&
			one.place === `1 of ${labels.length}` &&
			one.ticks >= 4 &&
			one.ticks <= 6 &&
			one.height <= one.box,
		`${tag}: a press on a row's name shows that value alone, with 4 to 6 ticks`,
		`${one.names.join()}, ${one.place}, ${one.ticks} ticks, ${Math.round(one.height)} of ${one.box} px`
	);
	if (phone) await press(page, '.map-dock .drive-nav [aria-label="Next value"]', phone);
	else await page.keyboard.press('ArrowDown');
	await ui.sleep(500);
	const next = await drawnRows(page);
	check(next.names.join() === labels[1], `${tag}: the next value follows`, next.names.join());
	if (phone) await press(page, '.map-dock .drive-nav .all', phone);
	else await page.keyboard.press('Escape');
	await ui.sleep(500);
	const all = await drawnRows(page);
	check(
		all.names.join() === labels.join() && all.place === null,
		`${tag}: ${phone ? '"All values"' : 'Escape'} brings the rows back`,
		all.names.join(', ')
	);
}

/** The point of `points` nearest `ms`. */
function pointAt(points, ms) {
	let best = points[0];
	for (const p of points) if (Math.abs(p.ts - ms) < Math.abs(best.ts - ms)) best = p;
	return best;
}

/** Page px of a lng/lat, and of the map's centre. */
const screenOf = (page, p) =>
	page.evaluate((p) => {
		const m = window.__kalaMap;
		const c = m.getContainer().getBoundingClientRect();
		const q = m.project([p.lng, p.lat]);
		const o = m.project(m.getCenter());
		return { x: c.left + q.x, y: c.top + q.y, cx: c.left + o.x, cy: c.top + o.y, rect: c.toJSON() };
	}, p);

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);


/**
 * Two fingers on the speed chart (CDP touch events): moving apart shrinks the km
 * window around their midpoint, moving together widens it, a double tap resets.
 */
async function pinchCheck(page, tag, check) {
	const cdp = await page.createCDPSession();
	const c = await page.$eval('.map-dock .flyby canvas', (e) => {
		e.scrollIntoView({ block: 'center' });
		const r = e.getBoundingClientRect();
		return { left: r.left, top: r.top, width: r.width, height: r.height };
	});
	// Near the chart's top: a toast can sit over its middle.
	const y = c.top + 15;
	const mid = c.left + c.width * 0.5;
	const span = async () => {
		const v = await page.$eval('.map-dock .flyby canvas', (e) => e.dataset.viewKm ?? null);
		if (!v) return null;
		const [a, b] = v.split(',').map(Number);
		return { a, b, w: b - a };
	};
	const touch = (type, xs, timestamp) =>
		cdp.send('Input.dispatchTouchEvent', {
			type,
			touchPoints: xs.map((x, id) => ({ x, y, id })),
			timestamp
		});
	const spread = async (from, to) => {
		await touch('touchStart', [mid - from, mid + from]);
		for (let i = 1; i <= 10; i++) {
			const h = from + ((to - from) * i) / 10;
			await touch('touchMove', [mid - h, mid + h]);
			await ui.sleep(20);
		}
		await touch('touchEnd', []);
		await ui.sleep(300);
	};
	const before = await span();
	await spread(20, 80);
	const zin = await span();
	check(
		!!zin && (!before || zin.w < before.w * 0.5),
		`${tag}: pinching out on the speed chart shrinks its km window`,
		`${before ? before.w.toFixed(2) : 'whole route'} -> ${zin ? zin.w.toFixed(2) : 'whole route'} km`
	);
	if (zin) {
		const centre = (zin.a + zin.b) / 2;
		await spread(80, 20);
		const zout = await span();
		check(
			!zout || zout.w > zin.w * 1.5,
			`${tag}: pinching in again widens it`,
			`${zin.w.toFixed(2)} -> ${zout ? zout.w.toFixed(2) : 'whole route'} km`
		);
		void centre;
	}
	await spread(20, 80);
	// The page takes two taps within 300 ms of their event times. Stamped here: a
	// loaded renderer acknowledges each CDP event too late to pace them by waiting.
	const t0 = Date.now() / 1000;
	for (const [type, at] of [
		['touchStart', 0],
		['touchEnd', 0.04],
		['touchStart', 0.1],
		['touchEnd', 0.14]
	])
		await touch(type, type === 'touchEnd' ? [] : [mid], t0 + at);
	await ui.sleep(300);
	check(!(await span()), `${tag}: a double tap shows the whole route again`);
	await cdp.detach();
}

/**
 * The speed chart's hover tip on the canvas: a "cursor" row (the heatmap bucket
 * under the pointer's height, with this position's history) and a "drive" row
 * (the white line's value at that km). The drive row must match the drive's own
 * speed at the stated clock time; the cursor row must follow the pointer's y.
 */
async function speedChartReadout(page, series, tag, check) {
	const c = await page.$eval('.map-dock .flyby canvas', (e) => {
		const r = e.getBoundingClientRect();
		return { left: r.left, top: r.top, width: r.width, height: r.height };
	});
	let x = c.left + c.width * 0.5;
	const tipAt = async (frac) => {
		await page.mouse.move(x, c.top + 40 + (c.height - 40 - 26) * frac);
		await ui.sleep(300);
		return page.evaluate(() => {
			const q = (s) => document.querySelector(`.map-dock .flyby .tip ${s}`)?.textContent ?? null;
			return { cur: q('.cur')?.replace(/\s+/g, ' ').trim(), drv: q('.drv')?.replace(/\s+/g, ' ').trim() };
		});
	};
	// A km with history: scan across the plot until the cursor row names a bucket.
	let hi = await tipAt(0.3);
	for (let f = 0.1; f < 0.95 && !/of fixes here/.test(hi.cur ?? ''); f += 0.05) {
		x = c.left + 46 + (c.width - 46 - 14) * f;
		hi = await tipAt(0.3);
	}
	const lo = await tipAt(0.7);
	console.log(`     hover texts: ${JSON.stringify(hi)} / ${JSON.stringify(lo)}`);
	check(!!hi.cur && !!hi.drv, `${tag}: the speed chart tip has a cursor row and a drive row`, `${hi.cur} | ${hi.drv}`);
	const lowOf = (t) => Number(/cursor (\d+)(?:–\d+)? km\/h/.exec(t.cur ?? '')?.[1]);
	check(
		lowOf(hi) > lowOf(lo),
		`${tag}: the cursor row follows the pointer's height`,
		`${lowOf(hi)} km/h at 30 %, ${lowOf(lo)} km/h at 70 % of the plot`
	);
	check(hi.drv === lo.drv, `${tag}: the drive row stays on the line while the pointer moves in y`, `${hi.drv} | ${lo.drv}`);
	const m = /drive (\d+) km\/h · (\d\d:\d\d:\d\d)/.exec(hi.drv ?? '');
	if (!check(!!m, `${tag}: the drive row names its speed and clock time`, hi.drv ?? '')) return;
	// The tip interpolates between the two fixes around the km; the series is
	// read over a few seconds either side of the stated clock time.
	const near = await page.evaluate(
		(t, kmh, clock) => {
			const [h, mi, se] = clock.split(':').map(Number);
			const at = (ms) => {
				const d = new Date(ms);
				return Math.abs(d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() - (h * 3600 + mi * 60 + se));
			};
			const v = t.map((ms, i) => [at(ms), kmh[i]]).filter(([d, k]) => d <= 8 && k != null);
			return v.length ? { lo: Math.min(...v.map((x) => x[1])), hi: Math.max(...v.map((x) => x[1])) } : null;
		},
		series.t,
		series.kmh,
		m[2]
	);
	check(
		!!near && Number(m[1]) >= near.lo - 1 && Number(m[1]) <= near.hi + 1,
		`${tag}: the drive row's speed is the drive's own speed at that time`,
		near ? `drive ${m[1]} km/h; series ${Math.round(near.lo)}-${Math.round(near.hi)} km/h within 8 s of ${m[2]}` : ''
	);
	await page.screenshot({ path: `/tmp/racursor_${tag.replace(/ /g, '_')}.png` });
}

ui.run(async ({ page, check, base, token }) => {
	for (const [vpName, vp] of VIEWPORTS) {
		await page.setViewport(vp);
		const phone = vpName === 'phone';
		for (const id of ui.DEVICE_IDS) {
			const d = await ui.newestDrive(page, id);
			if (!check(!!d, `${vpName} device ${id}: a drive of 24 h or less in its last active week`))
				continue;
			const tag = `${vpName} device ${id}`;
			try {
				await page.goto(`${base}/insights/route-analysis?${ui.tripQuery(d)}`, {
					waitUntil: 'networkidle2'
				});
				await page.waitForSelector('.map-dock .dock-bar', { timeout: 45000 });
				await ui.cameraSettled(page);
				const ends = await ui.tripEnds(page, d);
				if (!check(!!ends, `${tag}: the trip resolves through /extent`)) continue;
				// The page frames the linked trip: every point lands in the map area the
				// panel (rail and filter bar) and the band do not cover.
				// The frame follows the trip's load by a few frames: look until it is there.
				const frameOf = (pts) => {
					const m = window.__kalaMap;
					const c = m.getContainer().getBoundingClientRect();
					const r = (sel) => document.querySelector(sel)?.getBoundingClientRect();
					const rail = r('.ins-rail');
					const bar = r('.ins-filters');
					const dock = r('.map-dock');
					const box = {
						left: Math.max(c.left, rail ? rail.right : 0),
						top: Math.max(c.top, bar ? bar.bottom : 0),
						right: c.right,
						bottom: Math.min(c.bottom, dock ? dock.top : c.bottom)
					};
					let out = 0;
					for (const p of pts) {
						const q = m.project([p.lng, p.lat]);
						const x = c.left + q.x;
						const y = c.top + q.y;
						if (x < box.left || x > box.right || y < box.top || y > box.bottom) out++;
					}
					return { out, n: pts.length, box, zoom: m.getZoom() };
				};
				let framing;
				for (let i = 0; i < 20; i++) {
					await ui.cameraSettled(page);
					framing = await page.evaluate(frameOf, ends.points);
					if (framing.out === 0) break;
					await ui.sleep(500);
				}
				check(
					framing.out === 0,
					`${tag}: the page frames the trip inside the area the panel and band leave`,
					`${framing.n - framing.out}/${framing.n} points inside x ${Math.round(framing.box.left)}-${Math.round(framing.box.right)}, y ${Math.round(framing.box.top)}-${Math.round(framing.box.bottom)}, zoom ${framing.zoom.toFixed(2)}`
				);
				const series = await ui.api(
					page,
					`/api/drives/series?${new URLSearchParams({
						device: d.key,
						from: ends.extent.from,
						to: ends.extent.to
					})}`
				);

				// The Drive view needs a column besides speed; ignition is not drawn.
				const drawn = Object.keys(series).some(
					(k) => !['t', 'kmh', 'ignition', 'others'].includes(k)
				);
				// The button follows the series fetch: give it a moment before reading its absence.
				if (drawn)
					await page.waitForFunction(
						() =>
							[...document.querySelectorAll('.map-dock .dock-bar button')].some(
								(b) => b.textContent.trim() === 'Drive'
							),
						{ timeout: 15000 }
					).catch(() => {});
				else await ui.sleep(2500);
				const buttons = await page.$$eval('.map-dock .dock-bar button', (bs) =>
					bs.map((b) => b.textContent.trim())
				);
				if (!drawn) {
					check(
						!buttons.includes('Drive'),
						`${tag}: speed alone, so the band has no Drive view`,
						buttons.join(', ')
					);
					await page.waitForSelector('.map-dock .flyby canvas', { timeout: 45000 });
					if (!phone) await speedChartReadout(page, series, tag, check);
					else await pinchCheck(page, tag, check);
					continue;
				}
				check(buttons.includes('Drive'), `${tag}: the band has the Drive view`, buttons.join(', '));
				await view(page, 'Drive');
				await page.waitForSelector('.map-dock .dc svg', { timeout: 45000 });
				const labels = await page.$$eval('.map-dock .dc text.lab', (ts) =>
					ts.map((t) => t.childNodes[0].textContent.trim())
				);
				check(
					labels[0] === 'Speed' && labels.length > 1,
					`${tag}: the Drive view shows speed and value rows`,
					labels.join(', ')
				);
				await largeValueCheck(page, labels, phone, tag, check);

				// Map pointer on the line: the readout moves to that point; away from it, it clears.
				if (!phone) {
					const target = ends.points[Math.floor(ends.points.length / 3)];
					const at = await screenOf(page, target);
					await page.mouse.move(at.x, at.y);
					await ui.sleep(400);
					const r = await readout(page, series);
					check(
						!!r.clock && r.ms !== null && Math.abs(r.ms - target.ts) <= 120_000,
						`${tag}: the map pointer on the trip line sets the Drive readout to that point`,
						`${r.clock}, ${r.ms === null ? '-' : Math.round((r.ms - target.ts) / 1000)} s from the point`
					);
					// A spot of the map well away from every trip point.
					const far = await page.evaluate((pts) => {
						const m = window.__kalaMap;
						const c = m.getContainer().getBoundingClientRect();
						const dock = document.querySelector('.map-dock').getBoundingClientRect();
						const xy = pts.map((p) => m.project([p.lng, p.lat]));
						for (let fy = 0.15; fy < 0.9; fy += 0.1)
							for (let fx = 0.1; fx < 0.95; fx += 0.1) {
								const x = c.width * fx;
								const y = (Math.min(c.bottom, dock.top) - c.top) * fy;
								if (xy.every((q) => Math.hypot(q.x - x, q.y - y) > 60))
									return { x: c.left + x, y: c.top + y };
							}
						return null;
					}, ends.points);
					if (far) {
						await page.mouse.move(far.x, far.y);
						await ui.sleep(400);
						const gone = await readout(page, series);
						check(
							gone.clock === null,
							`${tag}: the pointer away from the line clears the Drive readout`,
							gone.clock ?? ''
						);
					} else check(false, `${tag}: a map spot more than 60 px from the trip`);

					await view(page, 'Speed × distance');
					await page.waitForSelector('.map-dock .flyby canvas', { timeout: 45000 });
					await page.mouse.move(at.x, at.y);
					await ui.sleep(400);
					const tip = await page.evaluate(
						() => document.querySelector('.map-dock .flyby .tip')?.textContent?.trim() ?? null
					);
					check(
						!!tip,
						`${tag}: the map pointer on the trip line sets the speed chart's readout (within ${NEAR_PX} px)`,
						tip ?? ''
					);
					await speedChartReadout(page, series, tag, check);
					await view(page, 'Drive');
					await page.waitForSelector('.map-dock .dc svg', { timeout: 45000 });
				}

				// Pressing on the chart: the map follows that point.
				const box = await chartBox(page);
				await page.mouse.move(box.left + CHART_ML + 0.6 * (box.width - CHART_ML - CHART_MR), box.y);
				await page.mouse.down();
				await ui.sleep(2500);
				const picked = await readout(page, series);
				const p = pointAt(ends.points, picked.ms ?? 0);
				const held = await screenOf(page, p);
				check(
					picked.ms !== null && dist(held, { x: held.cx, y: held.cy }) <= 25,
					`${tag}: pressing on the Drive chart centres the map on that trip point`,
					`${Math.round(dist(held, { x: held.cx, y: held.cy }))} px from the centre`
				);
				await page.mouse.up();

				// A map drag ends the follow: the camera stays where the drag left it.
				const r = held.rect;
				const dockTop = await page.evaluate(
					() => document.querySelector('.map-dock').getBoundingClientRect().top
				);
				// Bare map at both ends: a live device's marker keeps a press to itself, and
				// a release outside the map leaves the drag running. Where the markers lie
				// changes from run to run.
				const [dx, dy] = [-150, 80];
				const bare = await page.evaluate(
					(r, bottom, dx, dy) => {
						const map = (x, y) =>
							!!document.elementFromPoint(x, y)?.matches('canvas.maplibregl-canvas');
						for (const fy of [0.4, 0.3, 0.5, 0.2, 0.1])
							for (const fx of [0.7, 0.6, 0.8, 0.5]) {
								const x = r.left + r.width * fx;
								const y = r.top + (bottom - r.top) * fy;
								if (map(x, y) && map(x + dx, y + dy)) return { x, y };
							}
						return null;
					},
					r,
					Math.min(r.bottom, dockTop),
					dx,
					dy
				);
				if (!check(!!bare, `${tag}: a bare map spot to drag from`, bare ? `${Math.round(bare.x)},${Math.round(bare.y)}` : ''))
					continue;
				const { x: x0, y: y0 } = bare;
				await page.mouse.move(x0, y0);
				await page.mouse.down();
				for (let i = 1; i <= 10; i++)
					await page.mouse.move(x0 + (dx * i) / 10, y0 + (dy * i) / 10);
				await page.mouse.up();
				await ui.cameraSettled(page);
				const left = await screenOf(page, p);
				await ui.sleep(2000);
				const later = await screenOf(page, p);
				check(
					dist(left, { x: left.cx, y: left.cy }) > 60 &&
						Math.hypot(later.cx - left.cx, later.cy - left.cy) <= 3 &&
						dist(later, left) <= 3,
					`${tag}: a map drag ends the follow (the point stays off centre)`,
					`point ${Math.round(dist(later, { x: later.cx, y: later.cy }))} px from the centre, moved ${Math.round(dist(later, left))} px after the drag`
				);

				// The press again on a loaded host: every frame takes SLOW_FRAME_MS (the
				// failing runs measured 49-297 px off under load). The page blocks
				// each animation frame for that long while the press is held.
				await page.evaluate((ms) => {
					const until = performance.now() + 3500;
					const frame = () => {
						const t = performance.now();
						while (performance.now() - t < ms);
						if (t < until) requestAnimationFrame(frame);
					};
					requestAnimationFrame(frame);
				}, SLOW_FRAME_MS);
				await page.mouse.move(box.left + CHART_ML + 0.6 * (box.width - CHART_ML - CHART_MR), box.y);
				await page.mouse.down();
				await ui.sleep(2500);
				const slow = await screenOf(page, p);
				check(
					dist(slow, { x: slow.cx, y: slow.cy }) <= 25,
					`${tag}: with every frame ${SLOW_FRAME_MS} ms, pressing on the Drive chart still centres the map on that trip point`,
					`${Math.round(dist(slow, { x: slow.cx, y: slow.cy }))} px from the centre`
				);
				await page.mouse.up();
				await ui.cameraSettled(page);
			} catch (e) {
				check(false, `${tag}: stopped`, e instanceof Error ? e.message : String(e));
			}
		}
	}

	// Over 24 h: no trip of that length exists in the data (the longest 15-min-gap
	// run is under 17 h), so /extent's answer is widened by 25 h here and
	// the client rule is what is checked.
	await page.setViewport(VIEWPORTS[0][1]);
	const d = await ui.newestDrive(page, 30);
	if (!check(!!d, 'over 24 h: a drive to widen')) return;
	await page.setRequestInterception(true);
	page.on('request', async (req) => {
		if (!req.url().includes('/extent?')) return req.continue();
		const res = await fetch(req.url(), { headers: { cookie: `km_session=${token}` } });
		const body = await res.json();
		if (body.extent)
			body.extent.to = new Date(Date.parse(body.extent.to) + 25 * 3_600_000).toISOString();
		req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
	});
	await page.goto(`${base}/insights/route-analysis?${ui.tripQuery(d)}`, {
		waitUntil: 'networkidle2'
	});
	await page.waitForSelector('.map-dock .dock-bar', { timeout: 45000 });
	await ui.sleep(2500);
	const buttons = await page.$$eval('.map-dock .dock-bar button', (bs) =>
		bs.map((b) => b.textContent.trim())
	);
	check(
		!buttons.includes('Drive'),
		'over 24 h (synthetic, /extent widened by 25 h): the band has no Drive view',
		buttons.join(', ')
	);
	await page.setRequestInterception(false);
});
