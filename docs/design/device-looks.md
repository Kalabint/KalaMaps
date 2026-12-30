---
title: Device looks
parent: Design
---

# Device looks

A user's own view of a device: colour, icon, main device, on the map at start. Set behind the
gear of the `/map` device card.

- **Per user** (`km_users.prefs`), not on the device: it changes nothing for anybody else, so
  every user may set it. Shared pages and the machine interface do not read it.
- **The card grows, no sheet.** "For you" stands above the button row: the card hangs from its
  foot, so the gear stays under the finger and the rows of values give way.
- **No data actions there.** History, traffic statistics, export, import and delete stay in
  Settings > Devices, where a stray tap on the map cannot reach them.
- **One place decides a colour** (`deviceColor.ts`): an own colour, else the automatic one.
  Own colours are slots of the first eight automatic ones, so an unknown value cannot be stored.
- **The automatic colour and the category's icon are not stored:** picking them goes back to
  following the list and Traccar.
- **On the map at start** only sets the first tick of a page load; an address that names the
  device ticks it all the same.
