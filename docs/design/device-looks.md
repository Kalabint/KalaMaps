---
title: Device looks
parent: Design
---

# Device looks

A user's own view of a device: colour, icon, main device, "Show tracks when the map opens", card
rows. Set on the device's own settings page, `/settings/devices/[ref]`, which the gear of the `/map`
device card opens.

- **Per user** (`km_users.prefs`), not on the device: it changes nothing for anybody else, so
  every user may set it. Shared pages and the machine interface do not read it.
- **A page, not a part of the card:** the list of what a device sends does not fit on a card, and
  one place for a device's settings is enough. Each part of the page is a component of its own.
  Everyone who may see the device may open it; another's answers 404.
- **No data actions there.** History, traffic statistics, export, import and delete stand on
  Settings > Stored data; the page does not link to them, so that a stray tap on the map cannot
  reach them.
- **One place decides a colour** (`deviceColor.ts`): an own colour, else the automatic one.
  Own colours are slots of the first eight automatic ones, so an unknown value cannot be stored.
- **The automatic colour and the category's icon are not stored:** picking them goes back to
  following the list and Traccar.
- **Card rows** are one list for all devices (`positionItems`), and a list of its own for a device
  where the user says "This device"; it starts as a copy of what the card shows and is dropped by
  going back to "All devices". Traccar keeps this per device or group; KalaMaps knows no groups.
  `deviceCardKeys` is the one reading of it.
- **The device decides what there is to choose,** as in Traccar: every field and attribute it
  sends, by its own keys. `values.ts` is the one table of names and formats; a key that is not in
  it shows raw.
- **"Speed" and "Parked since" share one place on the card,** as only one of them says something.
  A row the card has shown stays while it is open: nothing is taken away under the finger.
- **Show tracks when the map opens** only sets the first tick of a page load; an address that names the
  device ticks it all the same.
