---
title: Pulse widgets
parent: Design
nav_order: 13
---

# Pulse widgets

The Device tab of `/statistics` is a list of widgets the user can add, remove and reorder. The All devices tab is not part of this. Code is the authority; this records the decisions.

## What a widget is

One card (or the hero), one file in `src/lib/components/pulse/widgets/<Name>.svelte`. Nothing on the tab is fixed, the hero and chart included. A widget gets a single prop, `ctx` (`PulseWidgetCtx`, `pulse/types.ts`): the device, range, selected day, `isToday`, `nowMs`, the loaded `detail` and `routine`, the device's `byDay` rows, the live series, and callbacks (`selectDay`, `setHoverTrip`). Its own derivations (totals, records, bands, routine formatting) live in the file. The page keeps loading, day selection and layout.

Widgets do not fetch. The exception is `Vehicle`, which wraps `VehiclePanel` and fetches `/api/vehicle` itself; it is mounted only while shown, so removing it removes the request.

A widget that has nothing to show (no routine yet, no speed data) renders nothing, and its slot collapses.

## Definition

Each file exports `widget: PulseWidgetDef` from `<script module>`:

| Field                  | Meaning                                                                                                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                   | kebab-case, `^[a-z][a-z0-9-]{0,39}$`, stable: it is what a saved layout stores. Renaming drops the widget from every saved layout                                                                                       |
| `title`, `description` | Edit-mode bar and the one-line entry in the Add widget list                                                                                                                                                             |
| `area`                 | `main` (left column, or the full width when `wide`) or `side`                                                                                                                                                           |
| `needs`                | subset of `detail`, `speedBands`, `cellDiscovery`, `routine`                                                                                                                                                            |
| `defaultOn`            | in the default layout                                                                                                                                                                                                   |
| `order`                | default position within the area                                                                                                                                                                                        |
| `wide`                 | optional, `main` only: spans the full page width. Not in the original field list: the hero, vehicle and km-per-day cards span both columns today, the trips card does not, and the default layout has to look as before |

## Registry

`pulse/registry.ts` collects `./widgets/*.svelte` with `import.meta.glob(..., { eager: true })`: a new widget type is a new file, nothing else. `validateWidgetDefs` (`pulse/layout.ts`) throws at import on a duplicate or malformed id, an unknown area or need, a missing title or description, or a `wide` side widget. The build does not evaluate the registry, so a bad definition surfaces as `/statistics` failing at request time; `tests/lib/pulse/widgets.test.ts` imports the registry and is the guard that catches it before then.

## Layout pref

`pulseWidgets: string[] | null` in `km_users.prefs` (`src/lib/userPrefs.ts`), written through `PUT /api/user/prefs`. Guard: `null`, or at most 50 unique ids matching the id pattern. Default `null`. It is not rendered on `/settings/preferences`, which lists its prefs by hand, not from the registry.

`resolveLayout(ids, defs)`:

- `null`: the `defaultOn` widgets, `main` before `side`, then `order` (ties by id).
- a list: its own order; ids with no definition and repeats are dropped, so a layout survives a deleted widget file. Each area keeps the relative order of the list.
- `[]` is a valid layout and shows nothing, which is not the same as `null`.

A saved layout is a snapshot: a widget added later does not appear in it, but is offered in Add widget. Under `null` a new `defaultOn` widget appears at its `order`. Edits (add, remove, move) first materialise `null` into the default list; Reset to default sets the draft back to `null`. Done stores `null` whenever the draft resolves to the default layout (same ids, same order; `layoutToStore`), so a no-op edit or a reset never freezes a snapshot and later defaults flow in. Add appends to the end of the widget's area. Move swaps with the neighbour in the same area.

## Editing

`Edit` in the header (Device tab, device selected). The draft is local; nothing is written until Done. Done PUTs the draft and leaves edit mode; the value sent is captured before the request and the edit controls are disabled while it runs; on failure the error shows in the panel and edit mode stays. Cancel discards. The shown set in edit mode is the draft, so adding a widget fetches the data it needs at once. Move is a pair of buttons within the area, not drag.

## Needs and query cost

The page sends the union of the shown widgets' `needs`:

- `/api/pulse/routine` is requested only while a shown widget needs `routine`.
- `/api/pulse` gets `parts` (`speedBands`, `cellDiscovery`) for the ones needed; see [Pulse](../dataflow.html). Absent means both on the API, but the page always sends the list, empty when neither is needed.
- `detail` (trips, series, tail) is always loaded: it carries the chart's data and the live extension. Naming it in `needs` documents the dependency; it does not gate a query.
- Removing a widget never reloads. Adding one whose part the last detail load did not ask for reloads the detail once. The parts attempted are recorded when a load starts, so a failed load does not retry by itself; the error stays until the device, range or wanted parts change.
- `pulse-hero` needs `cellDiscovery` for its new-cells tile, so that part is read while the hero is shown even with no `explored` widget.

## Adding a widget

Add `widgets/<Name>.svelte` with `export const widget` and a `ctx` prop. A new optional data part also needs its name in `PULSE_PARTS` (`pulse/layout.ts`), the `parts` handling in `api/pulse/+server.ts` and `WIDGET_NEEDS` (`pulse/types.ts`). Shared card styles are in `pulse/widgets.css` (scoped under `.pulse`); anything specific stays in the widget's own `<style>`.
