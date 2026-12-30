#!/usr/bin/env node
// Phone layout guard against a running webservice. On a phone, vh counts the
// browser toolbars as page, so 100vh is taller than what is visible; headless
// Chrome has no toolbars and hides that. This rewrites every vh length in the
// page's CSS to TOOLBAR x its value (dvh/svh/lvh untouched), then fails if the
// document can scroll or a menu sheet leaves the layout, or the server's markup
// shows a desktop part. Then, at two phone sizes and one held sideways, every panel and sheet a phone user can open (PANELS below): scrolled to
// its end (every scrollable ancestor and descendant), its last visible content
// must end at or above the bottom menu's top edge and the document must not
// scroll. The menu is position: fixed on a phone and takes no space, so a column
// that runs to the screen's bottom hides its last content behind it unless it
// carries its own clearance (pb-14). A panel that cannot be opened fails too.
// A panel's `checks` run first, on the panel as opened (Replay: the playback in
// view unscrolled, one scrolling element, the device named).
// Usage: node tests/ui/phone_layout.cjs [base] (mints a session; KM_ONLY=<regex> limits the
// panels, KM_SHOT=<prefix> saves a screenshot of each)
const crypto = require('crypto');
const ui = require('./harness.cjs');

const BASE = process.argv[2] || 'http://localhost:27155';
const { CHROME, CHROME_ARGS } = ui;
const TOOLBAR = 1.15;
const ROUTES = [
	'/map',
	'/trip-replay',
	'/statistics',
	'/statistics/drives',
	'/statistics/review',
	'/statistics/vehicle',
	'/statistics/route-analysis',
	'/statistics/live-delta',
	'/settings/devices'
];

const token = crypto.randomBytes(32).toString('hex');
const hash = crypto.createHash('sha256').update(token).digest('hex');
const sql = ui.sqlWith(ui.psqlFor(BASE));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** In the page: every vh length becomes k x itself, in sheets and inline styles. */
function inflateVh(k) {
	const re = /(-?[\d.]+)vh\b/g;
	const fix = (style) => {
		for (let i = 0; i < style.length; i++) {
			const p = style[i];
			const v = style.getPropertyValue(p);
			if (re.test(v)) style.setProperty(p, v.replace(re, (_, n) => `${n * k}vh`));
			re.lastIndex = 0;
		}
	};
	const walk = (rules) => {
		for (const r of rules) {
			if (r.style) fix(r.style);
			if (r.cssRules) walk(r.cssRules);
		}
	};
	for (const s of document.styleSheets) {
		try {
			walk(s.cssRules);
		} catch {
			/* cross-origin sheet (icon font): no lengths of ours */
		}
	}
	for (const el of document.querySelectorAll('[style*="vh"]')) fix(el.style);
}

/**
 * In the page: scroll every scrollable ancestor and descendant of `sel` to its
 * end, then measure. Last content = the lowest bottom edge of a visible leaf
 * (no element children, or a control/svg/img/canvas) in `sel`, each clipped to
 * the overflow ancestors that cut it (and the viewport), so content a hidden
 * overflow cuts off reports the cut line. The bottom menu's own leaves are not
 * content.
 */
function reachEnd(sel) {
	const root = document.querySelector(sel);
	if (!root) return null;
	const scrolls = (el) =>
		el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY);
	for (let pass = 0; pass < 2; pass++) {
		for (let el = root; el && el !== document.body; el = el.parentElement)
			if (scrolls(el)) el.scrollTop = el.scrollHeight;
		for (const el of root.querySelectorAll('*')) if (scrolls(el)) el.scrollTop = el.scrollHeight;
	}
	const CTL = /^(INPUT|SELECT|TEXTAREA|BUTTON|IMG|CANVAS|svg|VIDEO)$/;
	let last = null;
	let lastBottom = -Infinity;
	let leaves = 0;
	for (const el of root.querySelectorAll('*')) {
		if (el.closest('.bottom-menu') || (el.tagName !== 'svg' && el.closest('svg'))) continue;
		if (el.children.length && !CTL.test(el.tagName)) continue;
		const cs = getComputedStyle(el);
		const r = el.getBoundingClientRect();
		if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
		if (r.width === 0 || r.height === 0) continue;
		if (!CTL.test(el.tagName) && !el.textContent.trim()) continue;
		let bottom = Math.min(r.bottom, innerHeight);
		for (let a = el.parentElement; a; a = a.parentElement)
			if (getComputedStyle(a).overflowY !== 'visible')
				bottom = Math.min(bottom, a.getBoundingClientRect().bottom);
		leaves++;
		if (bottom > lastBottom) {
			lastBottom = bottom;
			last = el;
		}
	}
	const menu = [...document.querySelectorAll('.bottom-menu')]
		.map((e) => e.getBoundingClientRect())
		.find((r) => r.height > 0);
	return {
		menuTop: menu ? menu.top : null,
		lastBottom: leaves ? lastBottom : null,
		last: last
			? `${last.tagName.toLowerCase()}${last.className && typeof last.className === 'string' ? '.' + last.className.trim().split(/\s+/)[0] : ''} "${(last.textContent || last.getAttribute('aria-label') || '').trim().slice(0, 24)}"`
			: null,
		leaves,
		over: document.scrollingElement.scrollHeight - innerHeight
	};
}


/** Clicks the first element matching `sel` (optionally with text matching `re`); throws when none. */
async function click(page, sel, re) {
	const ok = await page.evaluate(
		(sel, re) => {
			const e = [...document.querySelectorAll(sel)].find(
				(x) => !re || new RegExp(re).test(x.textContent)
			);
			e?.click();
			return !!e;
		},
		sel,
		re ?? null
	);
	if (!ok) throw new Error(`nothing to click: ${sel}${re ? ` /${re}/` : ''}`);
	await sleep(500);
}
const wait = (page, sel) => page.waitForSelector(sel, { timeout: 30000 });
/** Opens the step behind the fold line `sel` unless it is open: the line toggles, and steps start open or folded. */
async function unfold(page, sel) {
	await wait(page, sel);
	if (!(await page.$(`${sel}[aria-expanded="true"]`))) await click(page, sel);
}

/**
 * Every panel and sheet a phone user can open: its name, the URL, how to open it
 * and the element whose last content is measured. `trip` is a drive's query
 * (device, from, to) and `name` its device's; the settings pages are listed from
 * settingsNav.ts.
 */
function panels(trip, name, live) {
	const list = [
		{
			name: '/map device panel, date range open',
			url: '/map',
			root: '.sidebar .panel-container',
			open: async (page) => {
				await click(page, '[aria-label="Toggle devices"]');
				await click(page, '.tr-dates .fold-line');
			}
		},
		{
			name: '/map Layers sheet, every tool ticked',
			url: '/map',
			root: '.layers-panel',
			open: async (page) => {
				await click(page, '[aria-label="Toggle layers"]');
				await page.evaluate(() => {
					for (const box of document.querySelectorAll('.layers-panel .lp-row input'))
						if (!box.checked) box.click();
				});
				await sleep(1500);
			}
		},
		{
			name: '/map trip card',
			url: `/map?${trip}`,
			root: '.pr-panel',
			open: (page) => wait(page, '.pr-panel .pr-grid, .pr-panel .pr-line')
		},
		{
			name: '/trip-replay panel, trip loaded',
			url: `/trip-replay?${trip}`,
			root: '.sidebar .panel-container',
			open: async (page) => {
				await wait(page, '.stats-row');
				if (!(await page.$('.sidebar.panel-open'))) await click(page, '.replay-header .panel-btn');
			},
			checks: (page) => ui.replayPanel(page, name)
		},
		{
			name: '/trip-replay panel, trip loaded, devices and drives open',
			url: `/trip-replay?${trip}`,
			root: '.sidebar .panel-container',
			open: async (page) => {
				await wait(page, '.stats-row');
				if (!(await page.$('.sidebar.panel-open'))) await click(page, '.replay-header .panel-btn');
				await unfold(page, '.device-panel .fold-line');
				await unfold(page, '.drives-step .fold-line');
			},
			checks: (page) => ui.replayPanel(page, name)
		},
		{
			name: '/trip-replay panel, a drive clicked in the open list, playing',
			url: `/trip-replay?${trip}`,
			root: '.sidebar .panel-container',
			open: async (page) => {
				await wait(page, '.stats-row');
				if (!(await page.$('.sidebar.panel-open'))) await click(page, '.replay-header .panel-btn');
				await unfold(page, '.device-panel .fold-line');
				await unfold(page, '.drives-step .fold-line');
				await wait(page, '.drive-list .row');
				await click(page, '.drive-list .row');
				await wait(page, '.dock .play-btn');
				await sleep(1500);
				await click(page, '.dock .play-btn');
				await sleep(1500);
				// An upright phone keeps the list open; a low window folds it for the playback.
				const open = !!(await page.$('.drives-step .fold-line[aria-expanded="true"]'));
				if (open !== page.viewport().height > 750)
					throw new Error(`the drive list is ${open ? 'open' : 'folded'} after a drive click`);
			},
			checks: (page) => ui.replayPanel(page, name)
		},
		{
			name: '/trip-replay panel, date range open',
			url: `/trip-replay?${trip}`,
			root: '.sidebar .panel-container',
			open: async (page) => {
				await wait(page, '.stats-row');
				if (!(await page.$('.sidebar.panel-open'))) await click(page, '.replay-header .panel-btn');
				await click(page, '.tr-dates .fold-line');
			}
		},
		{
			name: '/statistics Pulse, Device tab',
			url: '/statistics',
			root: 'main.pulse',
			open: () => sleep(1500)
		},
		{
			name: '/statistics Pulse, All devices tab',
			url: '/statistics',
			root: 'main.pulse',
			open: async (page) => {
				await click(page, 'main.pulse [role="tab"]', 'All devices');
				await sleep(2500);
			}
		},
		{
			name: '/statistics/drives, a drive open',
			url: `/statistics/drives?${trip}`,
			root: 'main.drives',
			open: (page) => wait(page, '.row.open')
		},
		{
			name: '/statistics/route-analysis, Device source, filters open',
			url: '/statistics/route-analysis',
			root: '.ins-filters',
			open: (page) => wait(page, '.ins-filters .device-panel')
		},
		{
			name: '/statistics/route-analysis, Route source, filters open',
			url: '/statistics/route-analysis',
			root: '.ins-filters',
			open: async (page) => {
				await click(page, '.ins-filters .cp-head .btn', '^Route$');
				await sleep(800);
			}
		},
		// A linked trip: its chart in the band, its card in the frame's dock under the band.
		...[
			['band', '.map-dock'],
			['trip card', '.ins-dock']
		].map(([part, root]) => ({
			name: `/statistics/route-analysis ${part}, a linked trip`,
			url: `/statistics/route-analysis?${trip}`,
			root,
			open: async (page) => {
				if (await page.$('.ins-collapse')) await click(page, '.ins-collapse');
				await wait(page, '.ins-dock .pr-panel');
				await wait(page, '.map-dock');
				await sleep(1500);
			}
		}))
	];
	if (live)
		list.push({
			name: '/statistics/live-delta band, a recorded drive fed live',
			url: `/statistics/live-delta?device=${encodeURIComponent(live.key)}`,
			root: '.map-dock',
			// The relay socket is the harness's, fed with the drive's own fixes.
			before: (page) => page.evaluateOnNewDocument(ui.liveShim),
			open: async (page) => {
				await wait(page, '[data-testid="live-delta"]');
				await ui.feedLive(page, live.fixes, { speedup: 40, untilMs: 150_000 });
				await wait(page, '.ldc svg');
				await sleep(2000);
			}
		});
	for (const [href, name] of [
		['/statistics', 'Pulse'],
		['/statistics/drives', 'Drives'],
		['/statistics/review', 'Review'],
		['/statistics/route-analysis', 'Route analysis'],
		['/statistics/live-delta', 'Live delta']
	])
		list.push({
			name: `${name}: Statistics tool menu sheet`,
			url: href,
			root: '.menu-sheet',
			open: async (page) => {
				await click(page, '.bottom-menu button', 'Statistics');
				await wait(page, '.menu-sheet');
			}
		});
	for (const href of [
		'/settings/devices',
		'/settings/preferences',
		'/settings/access-keys',
		'/settings/system',
		'/settings/users',
		'/settings/shares',
		'/settings/connections',
		'/settings/services/loader',
		'/settings/services/pruner',
		'/settings/services/fuposta'
	])
		list.push({ name: href, url: href, root: '.settings-main', open: () => sleep(1500) });
	list.push({
		name: '/settings page list sheet',
		url: '/settings/devices',
		root: '.menu-sheet',
		open: async (page) => {
			await click(page, '.bottom-menu button', 'Settings');
			await wait(page, '.menu-sheet');
		}
	});
	return list;
}

(async () => {
	const puppeteer = require('puppeteer-core');
	sql(`INSERT INTO km_sessions (token_hash, user_id, expires_at) VALUES ('${hash}', 1, now() + interval '45 minutes')`);
	let browser;
	let failed = 0;
	try {
		browser = await puppeteer.launch({
			executablePath: CHROME,
			headless: 'new',
			args: CHROME_ARGS
		});
		const page = await browser.newPage();
		await page.setViewport({ width: 390, height: 700, isMobile: true, hasTouch: true });
		await page.setCookie({ name: 'km_session', value: token, url: BASE });
		for (const route of ROUTES) {
			await page.goto(BASE + route, { waitUntil: 'networkidle2', timeout: 60000 });
			await sleep(1500);
			await page.evaluate(inflateVh, TOOLBAR);
			// The statistics tool sheet: the bottom bar's Statistics item opens it on a stats page.
			if (route.startsWith('/statistics')) {
				await page.evaluate(() =>
					[...document.querySelectorAll('.bottom-menu a, .bottom-menu button')]
						.find((e) => /Statistics/.test(e.innerText))
						?.click()
				);
				await sleep(600);
				await page.evaluate(inflateVh, TOOLBAR);
			}
			await sleep(300);
			const m = await page.evaluate(() => {
				const doc = document.scrollingElement;
				const layout = document.querySelector('.app-layout')?.getBoundingClientRect();
				const sheet = document.querySelector('.menu-sheet')?.getBoundingClientRect();
				return {
					over: doc.scrollHeight - innerHeight,
					sheetOut: sheet && layout ? Math.round(layout.top - sheet.top) : null
				};
			});
			const bad = m.over > 1 || (m.sheetOut !== null && m.sheetOut > 1);
			if (bad) failed++;
			console.log(
				`${bad ? 'FAIL' : 'ok  '} ${route}  document scrolls ${m.over} px` +
					(m.sheetOut === null ? '' : `, sheet above layout ${m.sheetOut} px`)
			);
		}
		// The first paint, before any script has read the window: none of the desktop's parts.
		await page.setJavaScriptEnabled(false);
		for (const route of ROUTES) {
			await page.goto(BASE + route, { waitUntil: 'networkidle2', timeout: 60000 });
			const shown = await page.evaluate(() =>
				[...document.querySelectorAll('.ins-rail, .ins-panel, .ins-panel-handle')]
					.filter((e) => e.getBoundingClientRect().width > 0)
					.map((e) => e.className.split(' ')[0])
			);
			if (shown.length) failed++;
			console.log(`${shown.length ? 'FAIL' : 'ok  '} ${route}  first paint: ${shown.join(', ') || 'no desktop part'}`);
		}
		await page.setJavaScriptEnabled(true);
		// Every panel and sheet, scrolled to its end, at two phone sizes and one held sideways.
		const drives = {};
		for (const id of [1, 30]) drives[id] = await ui.newestDrive(page, id);
		const d = drives[1] ?? drives[30];
		const trip = d ? ui.tripQuery(d) : '';
		const name = d ? (await ui.api(page, '/api/devices')).find((x) => x.id === d.deviceId)?.name : '';
		const ld = ui.LIVE_DRIVES[0];
		const ldDev = (await ui.api(page, '/api/devices')).find((x) => x.id === ld.deviceId);
		const live = ldDev
			? {
					key: `${ldDev.serverId}:${ldDev.id}`,
					fixes: ui.recordedDrive(ldDev.serverId, ld.deviceId, ld.from, ld.to)
				}
			: null;
		for (const [w, h] of [
			[390, 844],
			[412, 915],
			[844, 390]
		]) {
			await page.setViewport({ width: w, height: h, isMobile: true, hasTouch: true });
			for (const panel of panels(trip, name, live).filter((p) => !process.env.KM_ONLY || new RegExp(process.env.KM_ONLY).test(p.name))) {
				let m = null;
				let why = '';
				const shim = panel.before ? await panel.before(page) : null;
				try {
					await page.goto(BASE + panel.url, { waitUntil: 'networkidle2', timeout: 60000 });
					await sleep(1500);
					await page.evaluate(inflateVh, TOOLBAR);
					await panel.open(page);
					await sleep(1000);
					await page.evaluate(inflateVh, TOOLBAR);
					// Replay's "unscrolled" checks are for upright phones: a low window scrolls
					// the playback with the steps.
					for (const [ok, label, detail] of panel.checks && h > 750 ? await panel.checks(page) : []) {
						if (!ok) failed++;
						console.log(`${ok ? 'ok  ' : 'FAIL'} ${panel.name} ${w}x${h}: ${label}  (${detail})`);
					}
					if (h <= 750 && panel.url.startsWith('/trip-replay') && (await page.$('.dock'))) {
						const inColumn = !!(await page.$('.steps .dock'));
						if (!inColumn) failed++;
						console.log(`${inColumn ? 'ok  ' : 'FAIL'} ${panel.name} ${w}x${h}: the playback scrolls with the steps`);
					}
					m = await page.evaluate(reachEnd, panel.root);
					if (!m) why = `no ${panel.root} after opening`;
					else if (m.menuTop === null || m.lastBottom === null) why = 'no bottom menu or no content';
				} catch (e) {
					why = e instanceof Error ? e.message.split('\n')[0] : String(e);
				}
				if (process.env.KM_SHOT)
					await page.screenshot({ path: `${process.env.KM_SHOT}-${panel.name.replace(/\W+/g, '_')}-${w}.png` });
				if (shim) await page.removeScriptToEvaluateOnNewDocument(shim.identifier);
				const bad = why !== '' || m.over > 1 || m.lastBottom > m.menuTop + 0.5;
				if (bad) failed++;
				console.log(
					`${bad ? 'FAIL' : 'ok  '} ${panel.name} ${w}x${h}: ` +
						(why
							? `could not measure (${why})`
							: `last content ends ${Math.round(m.lastBottom)} (${m.last}), menu top ${Math.round(m.menuTop)}, ` +
								`${Math.round(m.menuTop - m.lastBottom)} px clear, document scrolls ${m.over} px`)
				);
			}
		}
	} finally {
		if (browser) await browser.close();
		sql(`DELETE FROM km_sessions WHERE token_hash = '${hash}'`);
	}
	process.exit(failed ? 1 : 0);
})();
