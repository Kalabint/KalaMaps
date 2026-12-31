---
title: Device selection
parent: Design
---

# Device selection

Every page that asks for a device shows the same list, `DevicePanel`: search, colour, state,
battery, servers, hidden and disabled devices.

- **Pulse, Review and Drives are of one device** (`picked`): a row picks it, there are no ticks,
  and the closed line carries the star of the main device. The arrow keys on that line step
  through the list. There are no arrow buttons: with them a name has no room on a phone.
- **On Review the panel lies over the map** and holds the room of its closed lines (range,
  presets, device), so that opening the list or the date panel moves nothing.

Which device a page is of, and what the next one gets:

- **The address** (`device=`) is what travels: menu links between the map, Replay and Insights
  carry it (`urlCarry.ts`). Pulse, Review and Drives write every pick into it, Replay and Route
  analysis the device of the drive they open.
- **On arrival** Pulse, Review, Drives, Replay and Route analysis take the address's device, else
  the main device, else one of their own (Pulse the most active, Review and Drives the newest
  fix, Replay the first listed, Route analysis none).
- **The shared selection** (`selectedDevices`) is what the map draws and Places lists. A pick on
  Pulse, Review or Drives leaves it alone; Replay and Route analysis borrow it and give it back
  on leaving; a pick on Places stays.
