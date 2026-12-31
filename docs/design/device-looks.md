---
title: Device looks
parent: Design
---

# Device looks

A user's own view of a device: colour, main device, "Tracks on Map", "Hide this
device", card rows.
Set on the device's settings page, `/settings/devices/[ref]`, which the gear of the `/map` device
card opens, beside the device's details, which are one for all users. The main device is also set by
the star of the [device list](device-selection.html) on Pulse, Review and Drives.
([Data flow](../dataflow.html#device-details-kept-here)).

- **Per user** (`km_users.prefs`), not on the device: it changes nothing for anybody else, so
  every user may set it. Shared pages and the machine interface do not read it.
- **The page is Traccar's form:** one narrow column, the parts Required, Extra and Attributes,
  the note below them and Cancel and Save. Traccar's way is known and works on a phone and a
  desktop alike. Nothing is stored before Save. Group, calendar, expiry and "disabled" are left
  out, as KalaMaps knows none, and there is no device image.
- **The note stands outside the folding parts,** so that it is always in sight.
- **A field emptied is given back to the sync.** That is all a user needs to know of `edited`.
- **The category is the icon,** one for all users: there is no icon of a user's own.
- Everyone who may see the device may open it; another's answers 404.
- **No data actions there.** History, traffic statistics, export, import and delete stand on
  Settings > Stored data; the page does not link to them, so that a stray tap on the map cannot
  reach them.
- **One place decides a colour** (`deviceColor.ts`): an own colour, else the automatic one.
  Own colours are slots of the first eight automatic ones, so an unknown value cannot be stored.
  The automatic colour is not stored: picking it goes back to following the list.
- **Card rows** are one list for all devices (`positionItems`), and a list of its own for a device
  where "For all devices" is off; it starts as a copy of what the card shows and is dropped by
  ticking it again. Traccar keeps this per device or group; KalaMaps knows no groups.
  `deviceCardKeys` is the one reading of it. The note can be ticked like an attribute.
- **The device decides what there is to choose,** as in Traccar: every field and attribute it
  sends, by its own keys. `values.ts` is the one table of names and formats; a key that is not in
  it shows raw.
- **"Speed" and "Parked since" share one place on the card,** as only one of them says something.
  A row the card has shown stays while it is open: nothing is taken away under the finger.
- **Tracks on Map** only sets the first tick of a page load: on, the device's tracks are drawn as
  soon as Map opens; off, they come when it is ticked in Map's list. Places starts with the same
  ticks where no page has set a selection. Replay picks its own device. An address that names the
  device ticks it all the same.
- **A tick on Settings > Devices selects, it stores nothing.** A tick that is a switch reads as a
  selection with nothing to do with it. The selected are changed together (Tracks on Map, Hide,
  Show) in one write; a line says only the exception, "not on Map" or "Hidden". The bar is that of
  Stored data (`BulkBar`), and nothing of the data stands in it.
- **Hiding is a flag of its own** (`deviceLooks.hidden`), apart from the tracks' tick and from
  "disabled": the device leaves the user's map, device lists, Replay, the Insights device lists, Pulse's
  choice and "All devices" tab and the count of the panel's "Hide disabled devices (N)". Its data goes on being loaded,
  and statistics over every device, shares, access keys, MCP and other users are as before.
- **One place decides it** (`shownDevices`, `deviceLooks.ts`): the layout gives the pages
  `authorizedDevices` without the hidden ones and `everyDevice` with them; the pages that read the
  list again put it through the same function. No page filters for itself. A main device that is
  hidden is not in the list, so Pulse picks as without one.
- **It stays where one looks after things:** Settings > Devices lists it muted as "Hidden" at the
  end of its section, and the device's page takes the flag off. Stored data is as before. An
  address that names it (`device=`) still opens it.
- **Colours do not move:** their order counts hidden devices too.
