import type { PulseWidgetComponent, PulseWidgetDef, PulseWidgetEntry } from './types';
import { validateWidgetDefs } from './layout';

/**
 * Every widgets/*.svelte, found by glob: a new widget type is a new file, with
 * its definition exported from the file's `<script module>`.
 */
const modules = import.meta.glob<{ default: PulseWidgetComponent; widget: PulseWidgetDef }>(
	'./widgets/*.svelte',
	{ eager: true }
);

export const WIDGETS: PulseWidgetEntry[] = Object.entries(modules)
	.sort(([a], [b]) => a.localeCompare(b))
	.map(([path, m]) => {
		if (!m.widget) throw new Error(`${path} exports no \`widget\` definition`);
		return { def: m.widget, component: m.default };
	});

validateWidgetDefs(WIDGETS.map((w) => w.def));

export const WIDGET_DEFS: PulseWidgetDef[] = WIDGETS.map((w) => w.def);

export const widgetComponent = (id: string): PulseWidgetComponent | undefined =>
	WIDGETS.find((w) => w.def.id === id)?.component;
