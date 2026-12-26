#!/usr/bin/env node
// Marking several drives in Replay's drive list (feat: slide-marking), against a
// running webservice, for a phone's busiest recent day:
//   desktop  a mouse press on a row dragged over the next rows marks them, with no
//            text selected and no click on the row it started on; the map frames
//            every marked drive; a tap on a marked row unmarks it, a ctrl-click
//            marks; Play with two marked drives skips the drive between them; a
//            single plain click is the drive pick it always was (nothing marked);
//            holding the pointer at the scroller's bottom edge scrolls and goes on marking.
//   phone    a vertical swipe scrolls the list and marks nothing; a long press,
//            then a drag, marks rows and does not scroll.
// Usage: node tests/ui/replay_multi_select.cjs [base] [desktop|phone]
const ui = require('./harness.cjs');
const { sleep } = ui;

const MODE = process.argv[3] === 'phone' ? 'phone' : 'desktop';
const ROW = '.drives .row[data-key]';

/** The day (local) of the phone's last 7 active days with most drives, and its drives newest first. */
async function busiestDay(page) {
	if (!page.url().startsWith(ui.BASE)) await page.goto(`${ui.BASE}/api/devices`);
	const dev = (await ui.api(page, '/api/devices')).find((d) => d.id === 1);
	const key = `${dev.serverId}:${dev.id}`;
	const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
	const tl = await ui.api(page, `/api/drives/timeline?${new URLSearchParams({ device: key, tz })}`);
	const last = tl.days.length ? tl.days[tl.days.length - 1][0] : tl.today;
	const [from, to] = await page.evaluate((day) => {
		const end = new Date(`${day}T00:00:00`).getTime() + 86_400_000;
		return [new Date(end - 14 * 86_400_000).toISOString(), new Date(end).toISOString()];
	}, last);
	const { drives } = await ui.api(page, `/api/drives?${new URLSearchParams({ device: key, tz, from, to })}`);
	const by = new Map();
	for (const d of drives) if (!d.cut) by.set(d.day, [...(by.get(d.day) ?? []), d]);
	const best = [...by.entries()].sort((a, b) => b[1].length - a[1].length)[0];
	if (!best) return null;
	const [day, list] = best;
	const [wf, wt] = await page.evaluate((day) => {
		const s = new Date(`${day}T00:00:00`).getTime();
		return [new Date(s).toISOString(), new Date(s + 86_400_000).toISOString()];
	}, day);
	return { key, day, drives: list, url: `${ui.BASE}/trip-replay?${new URLSearchParams({ device: key, from: wf, to: wt })}` };
}

const marked = (page) => page.$$eval(`${ROW}.marked`, (e) => e.map((r) => r.dataset.key));
/** The centres of rows `idx` after the first is scrolled to the top of the view, so they are all where they are measured. */
const rowBoxes = (page, idx, block = 'start') =>
	page.evaluate(
		(sel, idx, block) => {
			const rows = document.querySelectorAll(sel);
			rows[idx[0]].scrollIntoView({ block });
			return idx.map((i) => {
				const b = rows[i].getBoundingClientRect();
				return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
			});
		},
		ROW,
		idx,
		block
	);
const rowBox = async (page, i, block) => (await rowBoxes(page, [i], block))[0];
const deckIds = (page) =>
	page.evaluate(() => {
		const deck = window.__kalaMap._controls.find((c) => c._deck)?._deck;
		return (deck?.props.layers.flat(Infinity) ?? []).map((l) => l?.id).filter(Boolean);
	});
/** Every marked drive's first and last fix lies inside the map's canvas. */
async function allInView(page, drives) {
	const out = [];
	for (const d of drives) {
		const track = await ui.api(
			page,
			`/api/trip-replay/${d.deviceId}?${new URLSearchParams({
				from: new Date(d.startedAt).toISOString(),
				to: new Date(d.endedAt).toISOString(),
				zoom: '14',
				server: d.serverId
			})}`
		);
		const p = track.positions ?? [];
		if (p.length < 2) continue;
		const q = await ui.project(page, p[0], p[p.length - 1]);
		const inside = ([x, y]) => x >= 0 && x <= q.w && y >= 0 && y <= q.h;
		out.push(inside(q.a) && inside(q.b));
	}
	return out;
}
async function open(page, day) {
	await page.goto(day.url, { waitUntil: "networkidle2" });

	await page.waitForFunction((n, sel) => document.querySelectorAll(sel).length >= n, { timeout: 30000 }, 3, ROW);
	// A link opens the trip with the drives step folded: open it.
	if (await page.$eval('.drives', (e) => e.hidden)) await page.click('.drives-step .fold-line');
	await sleep(300);
	await ui.cameraSettled(page);
}

ui.run(
	async ({ page, check }) => {
		console.log(`load average ${require('os').loadavg()[0].toFixed(1)}`);
		const day = await busiestDay(page);
		if (!day || day.drives.length < 3) return check(false, 'device 1 has a day with 3 drives', `${day?.drives.length ?? 0}`);
		const info = (await ui.api(page, '/api/devices')).find((d) => d.id === 1);
		const withRef = day.drives.map((d) => ({ ...d, serverId: info.serverId, deviceId: 1 }));
		console.log(`day ${day.day}: ${day.drives.length} drives`);

		if (MODE === 'desktop') {
			// ---- a plain click: the drive pick, nothing marked
			await open(page, day);
			const b0 = await rowBox(page, 0);
			await page.mouse.click(b0.x, b0.y);
			await sleep(1500);
			check((await marked(page)).length === 0, 'one plain click marks nothing');
			check(
				(await page.$$eval(`${ROW}.open`, (e) => e.length)) === 1,
				'the clicked row is the open one'
			);
			check(
				!(await deckIds(page)).some((id) => id.startsWith('marked-')),
				'one drive: no extra layers'
			);

			// ---- mouse slide over rows 0..2
			await open(page, day);
			const pts = await rowBoxes(page, [0, 1, 2]);
			await page.mouse.move(pts[0].x, pts[0].y);
			await page.mouse.down();
			for (const p of pts.slice(1)) await page.mouse.move(p.x, p.y, { steps: 6 });
			const during = await marked(page);
			await page.mouse.up();
			check(during.length === 3, 'sliding over three rows marks them while the button is down', `${during.length}`);
			const sel = await page.evaluate(() => getSelection().toString());
			check(sel === '', 'the slide selects no text', JSON.stringify(sel));
			await sleep(1500);
			await ui.cameraSettled(page);
			check((await marked(page)).length === 3, 'the marks stay after the button is up');
			const ids = await deckIds(page);
			check(ids.filter((i) => i.startsWith('full-route-')).length === 1, 'one track layer for the marked drives of one device');
			const line = await page.$eval('.drives-step .fold-line .fl-text', (e) => e.textContent.replace(/\s+/g, ' ').trim());
			check(/^3 drives/.test(line), 'the drives step names the 3 drives', line);
			const three = withRef.slice(0, 3);
			const vis = await allInView(page, three);
			check(vis.length === 3 && vis.every(Boolean), 'the map frames all three marked drives', vis.join());

			// ---- taps
			const b1 = await rowBox(page, 1);
			await page.mouse.click(b1.x, b1.y);
			await sleep(800);
			check((await marked(page)).length === 2, 'a tap on a marked row unmarks it (two left)');
			const b3 = await rowBox(page, 3 < day.drives.length ? 3 : 1);
			await page.keyboard.down('Control');
			await page.mouse.click(b3.x, b3.y);
			await page.keyboard.up('Control');
			await sleep(800);
			check((await marked(page)).length === 3, 'a ctrl-click marks another row (gaps allowed)');

			// ---- Play over rows 0 and 2 with row 1 between them
			await open(page, day);
			const q = await rowBoxes(page, [0, 1, 2]);
			await page.mouse.click(q[0].x, q[0].y);
			await sleep(1000);
			await page.keyboard.down('Control');
			await page.mouse.click(q[2].x, q[2].y);
			await page.keyboard.up('Control');
			await sleep(2500);
			await ui.cameraSettled(page);
			const mk = await marked(page);
			check(mk.length === 2, 'rows 0 and 2 are marked, 1 is the gap', `${mk.length}`);
			// The stretch Play crosses: from the end of the older marked drive to the start of the newer.
			const span = { from: day.drives[2].endedAt, to: day.drives[0].startedAt };
			await page.evaluate(() => {
				const s = document.querySelector('.speed-slider');
				s.value = '60';
				s.dispatchEvent(new Event('input', { bubbles: true }));
			});
			// The marked drives last hours and the slider stops at 60x, so Play is not run through them:
			// it starts 5 s (of playback) short of the gap, and after it 20 s short of the end.
			const t0 = day.drives[2].startedAt;
			const t1 = day.drives[0].endedAt;
			const seen = [];
			const playFrom = async (ts, until) => {
				await page.$eval(
					'.dock input.slider',
					(s, v) => {
						s.value = String(v);
						s.dispatchEvent(new Event('input', { bubbles: true }));
					},
					Math.max(0, (ts - t0) / (t1 - t0))
				);
				await page.click('.play-btn[title="Play"]');
				const end = Date.now() + 120000;
				while (Date.now() < end) {
					await sleep(200);
					const t = await page.$eval('.pos-time', (e) => e.textContent.trim()).catch(() => '');
					if (t) seen.push([Date.now(), new Date(t.replace(' ', 'T')).getTime()]);
					if (!(await page.$('.play-btn.playing'))) break;
					if (t && seen.at(-1)[1] > until) break;
				}
			};
			await playFrom(span.from - 300_000, span.to + 60_000);
			// The slider stops the playback; Play then runs on to the end by itself.
			await playFrom(t1 - 1_200_000, Infinity);
			const inSpan = seen.filter(([, ts]) => ts > span.from + 2000 && ts < span.to - 2000);
			const wall = inSpan.length ? (inSpan[inSpan.length - 1][0] - inSpan[0][0]) / 1000 : 0;
			const realAt60 = (span.to - span.from) / 60000;
			check(seen.length > 4, 'Play advanced', `${seen.length} samples`);
			check(
				inSpan.length > 0 && wall <= 17,
				'Play crosses the stretch between the marked drives in the gap skip budget (15 s)',
				`${wall.toFixed(1)} s over ${((span.to - span.from) / 60000).toFixed(0)} min; at 60x it would take ${realAt60.toFixed(0)} s`
			);
			const lastTs = seen.length ? seen[seen.length - 1][1] : 0;
			// The clock stops on the first frame past the last fix, so the time shown runs over the
			// end by up to one frame at 60x: allow a frame of 1 s.
			const over = lastTs - day.drives[0].endedAt;
			check(
				over > -5000 && over <= 60_000 && !(await page.$('.play-btn.playing')),
				'Play reaches the end of the newest marked drive',
				new Date(lastTs).toISOString()
			);
		}

		if (MODE === 'desktop') {
			// ---- edge scroll: a short window, the pointer held at the scroller's bottom edge.
			// Short enough that the list overflows, tall enough to leave rows in it above the dock.
			await page.setViewport({ width: 1100, height: 600 });
			await open(page, day);
			const r = await page.evaluate((sel) => {
				const rows = [...document.querySelectorAll(sel)];
				const sc = rows[0].closest('.steps');
				rows[0].scrollIntoView({ block: 'start' });
				const b = sc.getBoundingClientRect();
				const f = rows[0].getBoundingClientRect();
				return {
					top: b.top,
					bottom: b.bottom,
					overflow: sc.scrollHeight - sc.scrollTop - sc.clientHeight,
					st: sc.scrollTop,
					y: f.top + f.height / 2,
					x: f.left + f.width / 2,
					n: rows.length
				};
			}, ROW);
			if (r.overflow < 40) console.log(`skip edge scroll  (the list does not overflow: ${r.overflow} px, ${r.n} rows)`);
			else {
				await page.mouse.move(r.x, r.y);
				await page.mouse.down();
				await page.mouse.move(r.x, r.y + 30, { steps: 5 });
				await page.mouse.move(r.x, r.bottom - 4, { steps: 10 });
				await sleep(2500);
				const st = await page.evaluate((sel) => document.querySelector(sel).closest('.steps').scrollTop, ROW);
				const n = (await marked(page)).length;
				await page.mouse.up();
				check(st > r.st + 20, 'holding the pointer at the bottom edge scrolls the list', `scrollTop ${Math.round(r.st)} -> ${Math.round(st)}`);
				check(n >= 3, 'and marking goes on with the rows that scroll in', `${n} marked`);
			}
		}

		if (MODE === 'phone') {
			await page.setViewport({ width: 390, height: 640, isMobile: true, hasTouch: true });
			await open(page, day);
			const geo = () =>
				page.evaluate((sel) => {
					const rows = [...document.querySelectorAll(sel)];
					const sc = rows[0].closest('.steps');
					return { st: sc.scrollTop, over: sc.scrollHeight - sc.clientHeight, n: rows.length };
				}, ROW);
			const g = await geo();
			// A swipe from the first row upwards.
			const b = await page.evaluate((sel) => {
				const r = document.querySelectorAll(sel)[0].getBoundingClientRect();
				return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
			}, ROW);
			const swipe = async (x, y, dy, hold) => {
				await page.touchscreen.touchStart(x, y);
				if (hold) await sleep(hold);
				for (let i = 1; i <= 8; i++) {
					await page.touchscreen.touchMove(x, y + (dy * i) / 8);
					await sleep(30);
				}
				await page.touchscreen.touchEnd();
				await sleep(600);
			};
			if (g.over < 40) console.log(`skip swipe scroll  (the list does not overflow: ${g.over} px)`);
			else {
				await swipe(b.x, b.y, -160, 0);
				const a = await geo();
				check(a.st > g.st, 'a vertical swipe scrolls the list', `scrollTop ${Math.round(g.st)} -> ${Math.round(a.st)}`);
				check((await marked(page)).length === 0, 'and marks nothing');
				await page.evaluate((sel) => (document.querySelector(sel).closest('.steps').scrollTop = 0), ROW);
			}
						// mid-scroller: the finger stays out of the edge zone, which would scroll on its own
			const b2 = await rowBox(page, 0, 'center');
			const h0 = await geo();
			const step = await page.evaluate((sel) => {
				const r = document.querySelectorAll(sel);
				return r[1].getBoundingClientRect().top - r[0].getBoundingClientRect().top;
			}, ROW);
			const sc = await page.evaluate((sel) => {
				const r = document.querySelector(sel).closest('.steps').getBoundingClientRect();
				return { top: r.top, bottom: r.bottom };
			}, ROW);
			console.log(`finger ${Math.round(b2.y)} -> ${Math.round(b2.y + step * 2)}, scroller ${Math.round(sc.top)}..${Math.round(sc.bottom)}`);
			await swipe(b2.x, b2.y, step * 2, 700);
			const h1 = await geo();
			const mk = await marked(page);
			check(mk.length >= 3, 'a long press then a drag marks the rows under the finger', `${mk.length} marked`);
			check(Math.abs(h1.st - h0.st) < 2, 'and does not scroll the list', `scrollTop ${Math.round(h0.st)} -> ${Math.round(h1.st)}`);
			const sel = await page.evaluate(() => getSelection().toString());
			check(sel === '', 'no text selected', JSON.stringify(sel));
		}
	},
	{ viewport: process.argv[3] === 'phone' ? { width: 390, height: 640, isMobile: true, hasTouch: true } : { width: 1440, height: 900 } }
);
