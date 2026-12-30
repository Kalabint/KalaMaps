/**
 * Which of the map's layers go together (MapWorkspace). Those with a `rank` each
 * colour the roads on the same scale with a meaning of their own, and one covers
 * the other, so only one of them is on. The others go with any.
 */
export type LayerRule = {
	name: string;
	/** Set: one of the "show one" layers. The highest stays where several are named at once. */
	rank?: number;
};

const isOne = (r: LayerRule) => r.rank !== undefined;

/** A set as an address names it, made to keep the rule. */
export function tidyLayers(on: ReadonlySet<string>, rules: readonly LayerRule[]): Set<string> {
	const [, ...covered] = rules
		.filter((r) => isOne(r) && on.has(r.name))
		.sort((a, b) => b.rank! - a.rank!);
	const next = new Set(on);
	for (const r of covered) next.delete(r.name);
	return next;
}

/** `name` switched over: off when it is on, else on with what it cannot go with off. */
export function switchLayer(
	on: ReadonlySet<string>,
	name: string,
	rules: readonly LayerRule[]
): Set<string> {
	const next = new Set(on);
	if (next.delete(name)) return next;
	if (rules.some((r) => r.name === name && isOne(r)))
		for (const r of rules) if (isOne(r)) next.delete(r.name);
	return next.add(name);
}
