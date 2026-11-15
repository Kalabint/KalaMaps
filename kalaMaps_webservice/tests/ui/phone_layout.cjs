#!/usr/bin/env node
// Phone layout guard against a running webservice. On a phone, vh counts the
// browser toolbars as page, so 100vh is taller than what is visible; headless
// Chrome has no toolbars and hides that. This rewrites every vh length in the
// page's CSS to TOOLBAR x its value (dvh/svh/lvh untouched), then fails if the
// document can scroll or a menu sheet leaves the layout. Then, on /map at two
// phone sizes, the Layers sheet with every tool ticked: scrolled to its end, its
// last row and last control must sit fully above the bottom menu.
// Usage: node tests/ui/phone_layout.cjs [base] (KM_SESSION=<token> or mints one)
const { execSync } = require('child_process');
const crypto = require('crypto');

const BASE = process.argv[2] || 'http://localhost:27155';
const CHROME =
	process.env.KM_CHROME ||
	'~/.cache/puppeteer/chrome/linux-150.0.7871.24/chrome-linux64/chrome';
const PSQL =
	'docker compose -f ./docker-compose.yml ' +
	'exec -T kalamaps_postgis psql -U kalamaps_user -d kalamaps_db -tAc';
const TOOLBAR = 1.15;
const ROUTES = [
	'/map',
	'/trip-replay',
	'/statistics',
	'/statistics/drives',
	'/statistics/vehicle',
	'/statistics/route-analysis',
	'/settings/devices'
];

const token = crypto.randomBytes(32).toString('hex');
const hash = crypto.createHash('sha256').update(token).digest('hex');
const sql = (q) => execSync(`${PSQL} "${q}"`, { stdio: ['ignore', 'pipe', 'inherit'] });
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

/** In the page: scroll every scrollable ancestor of the Layers panel to its end, then measure. */
function layersAtEnd() {
	const panel = document.querySelector('.layers-panel');
	for (let el = panel; el && el !== document.body; el = el.parentElement) {
		if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))
			el.scrollTop = el.scrollHeight;
	}
	const rows = [...panel.querySelectorAll('.lp-row')];
	const ctls = [...panel.querySelectorAll('.lp-ctl')];
	const lastCtl = ctls.at(-1)?.lastElementChild;
	return {
		menuTop: document.querySelector('.bottom-menu').getBoundingClientRect().top,
		rowBottom: rows.at(-1).getBoundingClientRect().bottom,
		ctlBottom: lastCtl ? lastCtl.getBoundingClientRect().bottom : null,
		rows: rows.length,
		over: document.scrollingElement.scrollHeight - innerHeight
	};
}

(async () => {
	const puppeteer = require('puppeteer-core');
	sql(`INSERT INTO km_sessions (token_hash, user_id, expires_at) VALUES ('${hash}', 1, now() + interval '10 minutes')`);
	let browser;
	let failed = 0;
	try {
		browser = await puppeteer.launch({
			executablePath: CHROME,
			headless: 'new',
			args: ['--no-sandbox', '--disable-dev-shm-usage']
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
		// The Layers sheet, every tool ticked, scrolled to its end.
		for (const [w, h] of [
			[390, 844],
			[412, 915]
		]) {
			await page.setViewport({ width: w, height: h, isMobile: true, hasTouch: true });
			await page.goto(`${BASE}/map?layers=tracks`, { waitUntil: 'networkidle2', timeout: 60000 });
			await sleep(1500);
			await page.evaluate(inflateVh, TOOLBAR);
			await page.click('[aria-label="Toggle layers"]');
			await sleep(400);
			await page.evaluate(() => {
				for (const box of document.querySelectorAll('.layers-panel .lp-row input'))
					if (!box.checked) box.click();
			});
			await sleep(1500);
			const m = await page.evaluate(layersAtEnd);
			if (process.env.KM_SHOT) await page.screenshot({ path: `${process.env.KM_SHOT}-${w}.png` });
			const bad =
				m.over > 1 ||
				m.rowBottom > m.menuTop + 0.5 ||
				(m.ctlBottom !== null && m.ctlBottom > m.menuTop + 0.5);
			if (bad) failed++;
			console.log(
				`${bad ? 'FAIL' : 'ok  '} /map Layers ${w}x${h}: ${m.rows} rows, document scrolls ${m.over} px, ` +
					`last row ends ${Math.round(m.rowBottom)}, last control ${m.ctlBottom === null ? '-' : Math.round(m.ctlBottom)}, menu top ${Math.round(m.menuTop)}`
			);
		}
	} finally {
		if (browser) await browser.close();
		sql(`DELETE FROM km_sessions WHERE token_hash = '${hash}'`);
	}
	process.exit(failed ? 1 : 0);
})();
