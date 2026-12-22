#!/usr/bin/env node
// Compares two runs of theme_snapshot.cjs, checks one run's contrast, or builds
// a page showing runs side by side.
// Usage: node tests/ui/theme_compare.cjs <before> <after> [--tolerance 6]
//        node tests/ui/theme_compare.cjs --contrast <dir>
//        node tests/ui/theme_compare.cjs --gallery <outdir> <run> [<run> ...]
// Exit 1 when the comparison finds differences or a text is under its contrast.
const fs = require('fs');
const path = require('path');

const ALPHA_TOLERANCE = 0.02;

// ── Colours ─────────────────────────────────────────────────────────────────

const COLOUR = /(?:rgba?|color|oklab|oklch)\([^()]*\)|#[0-9a-fA-F]{3,8}\b|\btransparent\b/g;

const gamma = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const byte = (v) => Math.min(255, Math.max(0, v * 255));

function fromOklab(L, a, b, alpha) {
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
	return [
		byte(gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
		byte(gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
		byte(gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)),
		alpha
	];
}

/** A computed colour as [r, g, b, a], r g b on 0..255. */
function rgba(text) {
	if (text === 'transparent') return [0, 0, 0, 0];
	if (text[0] === '#') {
		let h = text.slice(1);
		if (h.length < 6) h = [...h].map((c) => c + c).join('');
		const n = (i) => parseInt(h.slice(i, i + 2), 16);
		return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
	}
	const [fn, body] = text.slice(0, -1).split('(');
	const parts = body.split(/[\s,/]+/).filter(Boolean);
	if (fn === 'color') parts.shift();
	const num = (p, full = 1) => (p === 'none' ? 0 : p.endsWith('%') ? (parseFloat(p) / 100) * full : parseFloat(p));
	const alpha = parts[3] === undefined ? 1 : num(parts[3]);
	if (fn === 'color') return [byte(num(parts[0])), byte(num(parts[1])), byte(num(parts[2])), alpha];
	if (fn === 'oklab') return fromOklab(num(parts[0]), num(parts[1], 0.4), num(parts[2], 0.4), alpha);
	if (fn === 'oklch') {
		const C = num(parts[1], 0.4);
		const h = (num(parts[2]) * Math.PI) / 180;
		return fromOklab(num(parts[0]), C * Math.cos(h), C * Math.sin(h), alpha);
	}
	return [num(parts[0], 255), num(parts[1], 255), num(parts[2], 255), alpha];
}

/** A property value as its wording without the colours, and the colours. */
function split(value) {
	const colours = [];
	const shape = value.replace(COLOUR, (c) => {
		colours.push(rgba(c));
		return '◼';
	});
	return { shape, colours };
}

const near = (a, b, tol) =>
	Math.abs(a[3] - b[3]) <= ALPHA_TOLERANCE + 1e-9 &&
	((a[3] === 0 && b[3] === 0) || [0, 1, 2].every((i) => Math.abs(a[i] - b[i]) <= tol + 1e-9));

function same(a, b, tol) {
	const x = split(a);
	const y = split(b);
	return x.shape === y.shape && x.colours.every((c, i) => near(c, y.colours[i], tol));
}

// ── Runs ────────────────────────────────────────────────────────────────────

function load(dir) {
	const out = new Map();
	for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort())
		out.set(f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
	if (!out.size) throw new Error(`no states in ${dir}`);
	return out;
}

const list = (names) => (names.length > 4 ? `${names.slice(0, 4).join(', ')} +${names.length - 4}` : names.join(', '));

function compare(beforeDir, afterDir, tol) {
	const before = load(beforeDir);
	const after = load(afterDir);
	const n = { states: 0, signatures: 0, properties: 0, differences: 0 };
	const diffs = new Map();
	const lonely = { before: new Map(), after: new Map() };
	const note = (map, key, state) => map.set(key, [...(map.get(key) ?? []), state]);
	for (const [name, a] of after) {
		const b = before.get(name);
		if (!b) continue;
		n.states++;
		for (const sig of Object.keys(b.sigs)) if (!a.sigs[sig]) note(lonely.before, sig, name);
		for (const [sig, { p }] of Object.entries(a.sigs)) {
			const was = b.sigs[sig]?.p;
			if (!was) {
				note(lonely.after, sig, name);
				continue;
			}
			n.signatures++;
			for (const prop of new Set([...Object.keys(p), ...Object.keys(was)])) {
				n.properties++;
				const now = p[prop] ?? [];
				const old = was[prop] ?? [];
				const changed = !p[prop] ? old : now.filter((v) => !old.some((o) => same(o, v, tol)));
				if (!changed.length) continue;
				n.differences++;
				note(diffs, `${sig}\n    ${prop}: ${old.join(' | ') || '(none)'}  ->  ${now.length ? changed.join(' | ') : '(none)'}`, name);
			}
		}
	}
	for (const [key, names] of diffs) console.log(`${key}\n      in ${list(names)}`);
	for (const side of ['before', 'after']) {
		if (!lonely[side].size) continue;
		console.log(`\nsignatures only ${side}:`);
		for (const [sig, names] of lonely[side]) console.log(`  ${sig}  (${list(names)})`);
	}
	const missing = [...before.keys()].filter((k) => !after.has(k));
	const added = [...after.keys()].filter((k) => !before.has(k));
	if (missing.length) console.log(`states only before: ${missing.join(', ')}`);
	if (added.length) console.log(`states only after: ${added.join(', ')}`);
	const failed = [...after].filter(([, s]) => s.failed).map(([k]) => k);
	if (failed.length) console.log(`states whose steps did not finish (after): ${failed.join(', ')}`);
	console.log(
		`\nstates ${n.states}, signatures ${n.signatures}, properties compared ${n.properties}, differences ${n.differences}, ` +
			`signatures only before ${lonely.before.size}, only after ${lonely.after.size}`
	);
	return n.differences || lonely.before.size || lonely.after.size || missing.length || added.length;
}

// ── Contrast ────────────────────────────────────────────────────────────────

const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
const luminance = (c) => {
	const [r, g, b] = c.map((v) => {
		const s = v / 255;
		return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

function contrast(dir) {
	const found = new Map();
	const n = { texts: 0, map: 0, image: 0, under: 0 };
	for (const [name, st] of load(dir)) {
		for (const t of st.texts) {
			if (t.skip) {
				n[t.skip]++;
				continue;
			}
			n.texts++;
			// Under the last background lies the browser's canvas, white or dark.
			let bg = st.canvas === 'dark' ? [18, 18, 18] : [255, 255, 255];
			for (const c of [...t.bgs].reverse()) bg = over(rgba(c), bg);
			const fg = over(rgba(t.fg), bg);
			const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
			const ratio = (hi + 0.05) / (lo + 0.05);
			const need = t.size >= 24 || (t.bold && t.size >= 18.7) ? 3 : 4.5;
			if (ratio >= need) continue;
			n.under++;
			const key = `${t.sig}  ${ratio.toFixed(2)} < ${need}  ${t.fg} on rgb(${bg.map(Math.round).join(', ')})`;
			found.set(key, [...(found.get(key) ?? []), name]);
		}
	}
	for (const [key, names] of [...found].sort()) console.log(`${key}\n      in ${list([...new Set(names)])}`);
	console.log(
		`\ntexts checked ${n.texts}, under contrast ${n.under} (${found.size} distinct), ` +
			`skipped over the map ${n.map}, over a background image ${n.image}`
	);
	return found.size;
}

// ── Gallery ─────────────────────────────────────────────────────────────────

function gallery(out, runs) {
	fs.mkdirSync(out, { recursive: true });
	const shots = runs.map((r) => new Set(fs.readdirSync(r).filter((f) => f.endsWith('.png'))));
	const names = [...new Set(shots.flatMap((s) => [...s]))].sort();
	const cell = (file, i) =>
		shots[i].has(file)
			? `<td><a href="${encodeURI(path.relative(out, path.join(runs[i], file)))}"><img loading="lazy" src="${encodeURI(path.relative(out, path.join(runs[i], file)))}"></a></td>`
			: '<td>missing</td>';
	const rows = names.map((f) => `<tr id="${f.slice(0, -4)}"><th>${f.slice(0, -4)}</th>${runs.map((_, i) => cell(f, i)).join('')}</tr>`);
	fs.writeFileSync(
		path.join(out, 'index.html'),
		`<!doctype html><meta charset="utf-8"><title>Theme snapshots</title>
<style>body{font:13px sans-serif;margin:8px;background:#777;color:#000}table{border-collapse:collapse;width:100%;table-layout:fixed}
th,td{border:1px solid #444;padding:4px;vertical-align:top;overflow-wrap:anywhere}thead th{position:sticky;top:0;background:#ddd}
tbody th,.n{width:12em;background:#ddd}img{max-width:100%;height:auto;min-height:120px;display:block}</style>
<table><thead><tr><th class="n">state</th>${runs.map((r) => `<th>${path.basename(path.resolve(r))}</th>`).join('')}</tr></thead>
<tbody>${rows.join('\n')}</tbody></table>\n`
	);
	console.log(`${names.length} states, ${runs.length} runs: ${path.join(out, 'index.html')}`);
}

const argv = process.argv.slice(2);
const at = argv.indexOf('--tolerance');
const tolerance = at < 0 ? 6 : Number(argv.splice(at, 2)[1]);
if (argv[0] === '--contrast' && argv[1]) process.exit(contrast(argv[1]) ? 1 : 0);
else if (argv[0] === '--gallery' && argv.length > 2) gallery(argv[1], argv.slice(2));
else if (argv.length === 2) process.exit(compare(argv[0], argv[1], tolerance) ? 1 : 0);
else {
	console.error('usage: theme_compare.cjs <before> <after> [--tolerance n] | --contrast <dir> | --gallery <out> <run>..');
	process.exit(2);
}
