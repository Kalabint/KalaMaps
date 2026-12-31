// @vitest-environment node
// In node: the config loads esbuild, which refuses jsdom.
// The "Shared parts" rules (eslint-shared-parts.js) run through the real ESLint
// config on strings: each sees its bad example, so none matches nothing, and
// leaves the good one and its owner alone.
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({
	// The strings are no files of the project, which the type service would refuse.
	overrideConfig: {
		files: ['**/*.svelte'],
		languageOptions: { parserOptions: { projectService: false } }
	}
});

const PAGE = 'src/routes/(protected)/example/+page.svelte';
const script = (code: string, markup = '') => `<script lang="ts">\n${code}\n</script>\n${markup}\n`;

/** The ids of the shared-part rules that report on `code`, read as the file at `path`. */
async function hits(code: string, path = PAGE): Promise<string[]> {
	const [result] = await eslint.lintText(code, { filePath: path });
	const fatal = result.messages.find((m) => m.fatal);
	if (fatal) throw new Error(fatal.message);
	return [
		...new Set(
			result.messages
				.map((m) => m.ruleId ?? '')
				.filter((id) => id.startsWith('shared/') || id.startsWith('no-restricted-'))
		)
	];
}

const DECLARE = 'let { devices, fields, m, map, t, z, a }: Record<string, any> = $props();';
const markup = (body: string) => script(DECLARE, body);
const code = (body: string) => script(`${DECLARE}\n${body}`);

const CASES: [rule: string, bad: string[], good: string[]][] = [
	[
		'shared/device-list',
		[
			markup('<select>{#each devices as d (d.id)}<option>{d.name}</option>{/each}</select>'),
			markup('{#each a.devices as d (d.id)}<button>{d.name}</button>{/each}'),
			markup(
				'{#each devices.filter(Boolean) as d (d.id)}<input type="radio" value={d.id} />{/each}'
			)
		],
		[
			markup('{#each devices as d (d.id)}<input type="hidden" value={d.id} />{/each}'),
			markup('<select>{#each fields as f (f)}<option>{f}</option>{/each}</select>')
		]
	],
	[
		'shared/date-field',
		[markup('<input type="date" />'), markup('<input type="datetime-local" />')],
		[markup('<input type="time" />')]
	],
	[
		'shared/date-panel',
		[script("import DatePanel from '$lib/components/map/DatePanel.svelte';", '<DatePanel />')],
		[
			script(
				"import { ALL_FROM } from '$lib/components/map/DatePanel.svelte';\nconsole.log(ALL_FROM);"
			)
		]
	],
	[
		'shared/range-preset',
		[markup('<button>Today</button>'), code("console.log({ label: 'Yesterday' });")],
		[markup('<p>Today</p><button>Save</button>')]
	],
	[
		'shared/zoom-refetch',
		[
			code("m.on('moveend', () => fetch('/api/track'));"),
			code("map.on('zoomend', () => setTimeout(() => 1, 300));")
		],
		[code("m.on('moveend', () => a.schedule());"), code("m.on('click', () => fetch('/api/x'));")]
	],
	[
		'shared/metres-per-pixel',
		[
			code('console.log((40_075_016 * t) / 2);'),
			code('console.log(156543.03392 / t);'),
			code('console.log(t / (512 * 2 ** z));')
		],
		[code('console.log(512 * 2 ** 14);')]
	],
	[
		'shared/debounce',
		[
			code('let h: any;\nfunction f() { clearTimeout(h); h = setTimeout(f, 300); }\nf();'),
			code(
				'let h: any;\nfunction f() { if (h) clearTimeout(h); t = 1; h = setTimeout(f, 9); }\nf();'
			)
		],
		[
			code('let h: any, k: any;\nfunction f() { clearTimeout(h); k = setTimeout(f, 300); }\nf();'),
			// A poll that re-arms itself only while there is something to wait for.
			code('let h: any;\nfunction f() { clearTimeout(h); if (t) h = setTimeout(f, 300); }\nf();')
		]
	],
	[
		'shared/haversine',
		[
			code('console.log(2 * Math.asin(Math.sqrt(a)));'),
			code('console.log(Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));')
		],
		[code('console.log(Math.atan2(t, a), Math.sqrt(a));')]
	],
	[
		'shared/date-label',
		[
			code('console.log(new Date(t).toLocaleDateString());'),
			code('console.log(new Date(t).toLocaleString());')
		],
		[code('console.log(t.toLocaleString());')]
	],
	['shared/dialog', [markup('<dialog>?</dialog>')], [markup('<div role="dialog">?</div>')]],
	['no-restricted-globals', [code("confirm('Sure?');")], [code("askConfirm('Sure?');")]],
	['no-restricted-properties', [code("window.confirm('Sure?');")], [code("window.open('/');")]]
];

describe.each(CASES)('%s', (rule, bad, good) => {
	it.each(bad)('reports bad example %#', async (source) => {
		expect(await hits(source)).toEqual([rule]);
	});
	it.each(good)('leaves good example %#', async (source) => {
		expect(await hits(source)).toEqual([]);
	});
});

describe('who is let off', () => {
	const preset = markup('<button>Today</button>');

	it('lets an owner off its own rule and no other', async () => {
		const both = markup('<button>Today</button><input type="date" />');
		expect(await hits(both, 'src/lib/components/map/DatePanel.svelte')).toEqual([
			'shared/date-field'
		]);
		expect(await hits(preset)).toEqual(['shared/range-preset']);
	});

	it('reads a route folder in an owner path as it is written', async () => {
		const ticks = markup('{#each devices as d}<input type="checkbox" value={d.id} />{/each}');
		expect(await hits(ticks)).toEqual(['shared/device-list']);
		expect(await hits(ticks, 'src/routes/(protected)/settings/data/+page.svelte')).toEqual([]);
	});

	it('leaves a restarted timer to the modules under lib', async () => {
		const timer = 'let h: ReturnType<typeof setTimeout>;\nexport function f() {\n\tclearTimeout(h);\n\th = setTimeout(f, 9);\n}\n';
		expect(await hits(timer, 'src/lib/utils/example.ts')).toEqual([]);
	});
});
