---
title: Pulse widgets
parent: Design
nav_order: 13
---

# Pulse widgets

The Device tab of `/insights` is a list of widgets the user can add, remove and reorder. The All devices tab is not part of this. Code is the authority; this records the decisions.

## What a widget is

One card (or the hero), one file in `src/lib/components/pulse/widgets/<Name>.svelte`. Nothing on the tab is fixed, the hero and chart included. A widget gets a single prop, `ctx` (`PulseWidgetCtx`, `pulse/types.ts`): the device, range, selected day, `isToday`, `nowMs`, the loaded `detail` and `routine`, the device's `byDay` rows, the live series, and callbacks (`selectDay`, `setHoverTrip`). Its own derivations (totals, records, bands, routine formatting) live in the file. The page keeps loading, day selection and layout.

Widgets do not fetch. The exceptions are `Vehicle`, which wraps `VehiclePanel` and fetches `/api/vehicle`, and `places-map` (`/api/pulse/places`, `/api/places/stays`, `/api/places/dismissed`); a widget is mounted only while shown, so removing it removes the request.

A widget that has nothing to show (no routine yet, no speed data) renders nothing, and its slot collapses.

## Definition

Each file exports `widget: PulseWidgetDef` from `<script module>`:

| Field                  | Meaning                                                                                                                           |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `id`                   | kebab-case, `^[a-z][a-z0-9-]{0,39}$`, stable: it is what a saved layout stores. Renaming drops the widget from every saved layout |
| `title`, `description` | Edit-mode label and the one-line entry in the Add widget list                                                                     |
| `needs`                | subset of `detail`, `speedBands`, `cellDiscovery`, `routine`                                                                      |
| `defaultOn`            | in the default layout                                                                                                             |
| `order`                | default position in the list (ties by id)                                                                                         |
| `wide`                 | optional: the default width is full (spans every column) instead of one column. The user can override it per widget               |

There is no area: the page is one list, and the columns are computed in script (below).

## Registry

`pulse/registry.ts` collects `./widgets/*.svelte` with `import.meta.glob(..., { eager: true })`: a new widget type is a new file, nothing else. `validateWidgetDefs` (`pulse/layout.ts`) throws at import on a duplicate or malformed id, an unknown need, or a missing title or description. The build does not evaluate the registry, so a bad definition surfaces as `/insights` failing at request time; `tests/lib/pulse/widgets.test.ts` imports the registry and is the guard that catches it before then.

## Layout model

The list is cut into blocks at each full-width widget. A block of column-width widgets is a row of flex columns; `buildPlan` (`pulse/layout.ts`) splits the block's list into k contiguous runs, one per column, so that the tallest column is as short as possible (a linear partition over the measured card heights). Order is kept: down column 1, then column 2. A full-width widget is a block of its own. On a phone k is 1 and the page is the list order.

k comes from the container width: as many columns as keep each at least 380 px with 14 px gaps (`columnCount`), so a container of 774 px gets 2 and one of 1168 px gets 3. The page content is capped at 1240 px, which caps k at 3; how that maps to a viewport depends on the navigation rail, so no viewport widths are stated here.

The user's order is never changed automatically; only the split into columns is computed. That is the "within reason": the columns come out near equal height and the preference is kept. A tall card can still leave a gap at a column bottom, and a column can run uneven after the data changes, until the next recompute.

**Why the split stays put.** CSS multi-column was tried first: it balances well, but the browser re-breaks the columns on any height change, so a day pick (the trips card changes height) or the routine data landing moved cards, including links the reader was about to click, into another column. The split is therefore computed in script from heights measured at a few events, and rendered as explicit columns.

Heights are measured only once the device's data has settled (detail loaded, and the routine if a shown widget needs it): never from cards that are still empty, which would give a lopsided split that then jumps when the data lands. Until then the previous split stays (a count split on the very first open). A measurement runs when the data settles, and, while settled, when:

- the layout changes (edit mode entered or left, add, remove, drop, move, width toggle, reset);
- the device or the range changes (these unsettle the data, so the measurement comes at the settle);
- the column count changes (resize);
- the container mounts, but only if a measurement came due while it was unmounted (another tab showed) and the data has settled by then; if it has not, the flag stays and the settle measures. Otherwise the heights and the split are kept, so a return renders the same split and remounts nothing, even if a height drifted meanwhile.

Nothing else re-measures: not a day pick, a hover, a live fix or a later height change. While a drag is live, a due measurement is deferred to the end of the drag (and run there only if the data is settled; otherwise the settle measures), so the columns do not re-split under the pointer; a drag is cancelled when edit mode ends, a save starts, or the device, range or tab changes. The measurement runs after the render and before the paint, so a re-split does not flash. A card that moves to another column is remounted, which is why it happens only at these events; a card that stays in its column is not. A widget with its own fetch therefore refetches only if a recompute moves it; both are full width by default and do not move.

A block of column-width widgets always renders k equal columns, the trailing ones empty when the run is short, so a lone column-width card is one column wide.

Widgets are keyed by id inside their column; a column block is keyed by its ordinal among the column blocks (`c:0`, `c:1`, ...) and a full-width block by its widget (`f:<id>`, a different prefix, so no id can collide). A reorder inside a block, or removing a full-width card above the only column block, keeps the key. An edit that adds or removes a column block ahead (a full-width card added, moved or toggled between column cards, say) renumbers the later blocks and remounts their cards; that is accepted, it only happens on an edit.

## Layout pref

`pulseWidgets: string[] | null` in `km_users.prefs` (`src/lib/userPrefs.ts`), written through `PUT /api/user/prefs`. Default `null`. It is not rendered on `/settings/preferences`, which lists its prefs by hand, not from the registry.

Entries are `id` (the definition's default width) or `id:full` / `id:col` (explicit width). Guard: `null`, or at most 50 entries matching `^[a-z][a-z0-9-]{0,39}(:(full|col))?$` whose ids are unique (a width does not make an id new). Arrays written before widths existed (bare ids) stay valid and read as the default width.

`resolveLayout(entries, defs)`:

- `null`: the `defaultOn` widgets by `order`, each at its default width.
- a list: its own order; ids with no definition, malformed entries and repeats (the first wins) are dropped, so a layout survives a deleted widget file.
- `[]` is a valid layout and shows nothing, which is not the same as `null`.

`serializeLayout` writes a width suffix only where it differs from the definition's default, so toggling a width twice returns to the bare id.

A saved layout is a snapshot: a widget added later does not appear in it, but is offered in Add widget. Under `null` a new `defaultOn` widget appears at its `order`. Edits (add, remove, move, drop, width) first materialise `null` into the default list; Reset to default sets the draft back to `null`. Done stores `null` whenever the draft equals the default layout, widths included (`layoutToStore`), so a no-op edit or a reset never freezes a snapshot and later defaults flow in. Add appends to the end at the default width.

## Editing

`Edit` in the header (Device tab, device selected). The draft is local. Nothing is written until a save path runs: Done, the header Edit toggle while editing, or Reset to default (which saves `null`). Each PUTs and leaves edit mode; the value sent is captured before the request and the edit controls are disabled while it runs; on failure the error shows in the panel and edit mode stays. Cancel discards the edits and leaves. The header Edit button toggles: while editing, a click is Done (save, then leave). Reset to default is "restore default layout": it saves the default (`null`) and leaves in one step, with no confirmation. All three save paths share `persistLayout` (`pulse/save.ts`): on a failed save edit mode stays and the error shows. The shown set in edit mode is the draft, so adding a widget fetches the data it needs at once.

Each card carries a compact pill of controls on its top edge, half over the border (the slot's top padding holds the upper half, because a column clips what pokes out above its first card): a grip, a width toggle (full or column), move up, move down, remove. The grip is for pointers only (`tabindex=-1`, hidden from assistive technology); up and down are the keyboard route, and focus returns to the same control after the card has moved. A widget whose body is empty shows its title in the bar instead, so it can still be found. Up and down move one place in list order.

Drag and drop uses pointer events, so mouse and touch share one path. The grip starts a press; the drag goes live only once the pointer has moved more than 6 px, so a click, or a drop back on its own slot, changes nothing (the card's own slot is a target that keeps its index, and a drop that resolves to the current index is dropped). `touch-action: none` is on the grip only, so the page still scrolls elsewhere. Only the pointer that started the drag steers it; the drag is abandoned on Escape, a cancelled pointer, a lost pointer capture, a window blur or a move with no button down. A Ctrl- or Meta-press does not start one.

Once live, the card follows the pointer by a transform and nothing reflows until the drop; the card under the pointer takes the drop before it (top half) or after it (bottom half), and the nearest card when the pointer is in a gap. The insert line is drawn on the pointer side of the card under the pointer: its top edge for the top half (the drop goes before it), its bottom edge for the bottom half (after it), as wide as that card, so a column card gets a column-wide line and a full-width card a full-width one. No line is drawn, and a drop changes nothing, when the resolved index is the card's own (its own slot, or the index it already has). The index drawn is the index dropped (`dropIndexFor`). The line says where the card goes in the list, not which column it ends up in: the split is recomputed after the drop, so the card can land in another column than the one under the pointer. Near the top or bottom of the scroll area the page scrolls, at up to 900 px/s and by elapsed time, and only while the drag is live. A drop is `reorderWidget(entries, defs, id, index)`, where `index` is a position in the list without the dragged widget; the split is then recomputed like any layout change. Once the re-split has rendered, the moved card is highlighted for about 1.5 s (the app's blue, fading), after every drop and restarted by a repeated one; when the data was still loading at the drop, the highlight waits for the settle's re-split, so it never marks an interim position. The card is scrolled into view only when its top is off-screen (a card taller than the scroll area aligns its top, so its title and edit pill stay visible). The user sees where it went even when the split put it in another column. That is the "within reason": the order is the user's, the column comes from the split recomputed after the drop.

## Places map

`places-map` shows where a device has been in the chosen range: on a map the roads driven, the places stayed at and the new ground, and under it one line per local day. On by default, at full width.

- **Places are the places page's** ([Places](places.html), "The places page"), found over a year of the device's stays, so that both find the same spots and Home and Work. The card shows those with a stay in the range. A dismissed spot's stays are drawn as blocks, so that the day does not read as unrecorded, but it gets no dot and no row.
- **Nothing is drawn that is not on record:** a block needs a stay with both ends known (a running one ends at the newest position), a drive line a stored drive, not the gap between two stays.
- **Roads** are one `/api/trip-replay` track over all drives of the range, cut into them by the times of `/api/drives`. It is asked as a viewport patch as wide as the world: that filters nothing and keeps the 60,000-row cap, where a window read steps two levels coarser above 10,000 rows, to 256 m or beyond for a busy month. Zoom 12 (64 m). A line is wider where more drives share it, counted in cells of 45 m.
- **Names** are placed by MapLibre against each other (variable anchors, no overlap, most time first): the user's, else the page's first suggestion in italics. The tiles are asked for the first 20 and those listed.
- **What MapLibre cannot see** is worked out after every camera move (`utils/placesNames.ts`): it knows neither the lines under a name nor the map's edge, so each dot gets its own order of sides, those over the least road first, none that would cut the name; with no side left the name is left out. The new ground's label goes beside the outline with the most room clear of roads, dots and controls, and is placed before the names; with room nowhere, the figure stands in the card's head.
- **The week:** 7 days with names, 14 with lower lines, 30 as a calendar without names. The axis follows the wall clock, also on the days summer time begins or ends.
- **Pressing** a day shows that day alone on the map; pressing a place (dot, block or row) fades the others and offers "Edit place". Escape releases both.

It fetches for itself (`needs` is empty): the new ground and the drives with their track when device or range change, the stays when the device changes. In the card the map yields to page scroll (no wheel zoom; on touch screens no one-finger drag or pinch); Full screen gives it every gesture.

## Needs and query cost

The page sends the union of the shown widgets' `needs`:

- `/api/pulse/routine` is requested only while a shown widget needs `routine`, for the page's chosen range: the tiles follow the range like the rest of the page, and the read is made again only when the range or the device changes.
- `/api/pulse` gets `parts` (`speedBands`, `cellDiscovery`) for the ones needed; see [Pulse](../dataflow.html). Absent means both on the API, but the page always sends the list, empty when neither is needed.
- `detail` (trips, series, tail) is always loaded: it carries the chart's data and the live extension. Naming it in `needs` documents the dependency; it does not gate a query.
- Removing a widget never reloads. Adding one whose part the last detail load did not ask for reloads the detail once. The parts attempted are recorded when a load starts, so a failed load does not retry by itself; the error stays until the device, range or wanted parts change.
- `pulse-hero` needs `cellDiscovery` for its new-cells tile, so that part is read while the hero is shown even with no `explored` widget.

## Adding a widget

Add `widgets/<Name>.svelte` with `export const widget` and a `ctx` prop. A new optional data part also needs its name in `PULSE_PARTS` (`pulse/layout.ts`), the `parts` handling in `api/pulse/+server.ts` and `WIDGET_NEEDS` (`pulse/types.ts`). Shared card styles are in `pulse/widgets.css` (scoped under `.pulse`); anything specific stays in the widget's own `<style>`.
