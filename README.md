<h1 align="center">
  <img src="docs/assets/logo.svg" alt="" width="150"><br>
  KalaMaps
</h1>

<p align="center">Mapping your Adventure, one Track at a Time!<br>In the works since February 2022</p>

<!-- The wide logo, not shown for now: docs/assets/kalamaps-logo-white.svg -->

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/map.png">
  <img alt="KalaMaps: years of tracks at once, coloured by speed" src="docs/screenshots/map-bright.png">
</picture>

## About

KalaMaps puts your entire position history on screen at once: a zoom-adaptive point map built for big datasets (tested to 20 million points), with statistics tools and trip replay on top. It takes different data sources: preferably Traccar and phones over the OsmAnd protocol, but also GPX and GeoJSON files. It works best with trackers that send often: at least every 30 seconds while driving, as longer gaps do not count in the traffic statistics, and ideally one to five times a second (1–5 Hz); ten positions a second are no problem (tested with 189 simulated cars and 4 million positions).

With KalaMaps you can:

- See everywhere you have been on one map, not only the last days
- Watch your devices live, with the way they will probably take
- Look into a single drive: speed, engine values, alarms
- Learn how fast a road usually is, by hour and direction, from your own drives
- Find the places you spend time at, and look back on a month or a year
- Share a device or a drive by a link, or a drive as a picture or video
- Bring in old tracks from GPX, GeoJSON and Google Timeline
- Let your own programs and AI assistants read it all

Built on SvelteKit 2 (Svelte 5) + PostgreSQL/PostGIS + H3, with Python data-plane services, all under Docker Compose.

## Screenshots

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/live.png">
  <img alt="KalaMaps: a car followed live, the likely way ahead drawn in front of it" src="docs/screenshots/live-bright.png">
</picture>

*Live, with the likely way ahead*

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/drive.png">
  <img alt="KalaMaps: one drive on the map, its speed and engine values in a chart below" src="docs/screenshots/drive-bright.png">
</picture>

*A drive with its engine values*

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/heatmap.png">
  <img alt="KalaMaps: hexagons along the roads, higher and coloured by speed" src="docs/screenshots/heatmap-bright.png">
</picture>

*Traffic map*

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/replay.png">
  <img alt="KalaMaps: a drive played back, with the usual speeds on the road ahead" src="docs/screenshots/replay-bright.png">
</picture>

*Replay*

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/review.png">
  <img alt="KalaMaps: distance, drives and days of one month" src="docs/screenshots/review-bright.png">
</picture>

*Review of a month*

## Disclaimer

KalaMaps is under heavy development.

- **Expect bugs and breaking changes.** Pages, settings and tables get renamed, and old links stop working.
- **Back up before you update** ([Backups](docs/backups.md)): each service converts the database when it starts.
- **Do not update automatically.** There are no release notes; the commits say what changed.
- **Keep your original data**, in Traccar or as files.

## Where positions come from

- **Traccar**: one server or several, with the history they hold and live positions
- **Phones and trackers** that send over the OsmAnd protocol, without a Traccar; Traccar Client is set up by scanning a QR code
- **Files**: GPX, GeoJSON, Google Timeline and KalaMaps' own exports ([Import tracks](docs/import.md))

## Quick Start

Ask your AI assistant to set it up, if it can run commands on the machine:

> Set up KalaMaps on this machine. Follow https://github.com/Kalabint/KalaMaps/blob/main/docs/agent-setup.md

Or do it yourself. Needs Docker with Compose. Positions come from a Traccar server, from phones and trackers that send to KalaMaps over the OsmAnd protocol, or from track files.

```bash
git clone https://github.com/Kalabint/KalaMaps.git
cd KalaMaps
cp .env.template .env    # set KM_ADMIN_PASSWORD and POSTGRES_PASSWORD
docker compose up -d
```

Open `http://<your-host>:27155`, log in as the seeded admin, and add your Traccar server under **Settings → Connections** or a phone under **Settings → Devices**. To look around first, press **Try it with demo data** on the map: ten weeks of four simulated people and two taxis that drive live, removed again with **Remove demo data**.

Plain HTTP works as is; behind an HTTPS proxy set `KM_TRUSTED_PROXIES` (see [Deployment](docs/deployment.md)).

Directions on the map, and Route analysis along them, need your own OSRM server: set `PUBLIC_OSRM_BASE_URL` in `.env` to the address that serves `/routed-car`, `/routed-bike` and `/routed-foot`.

## Features

### Map

- The whole history at once, thinned to what a zoom level can show, down to 8 m, and coloured by speed
- High-performance WebGL rendering (DeckGL + MapLibre GL)
- Live positions over WebSocket beside it
- Heatmap of the tracks, travel-time areas, fog of war and place names as layers
- Passes: every drive that went past a spot you tap

### Traffic map

- Speed, spread, direction, density, braking and acceleration for each hexagon of road, from your own drives, by hour of the day
- As cells, flat or in 3D, or as a flow of particles moving at the usual speed

### The way ahead

- The way a moving car will probably take, with its branches, read off your earlier drives through the same spot in the same direction; where there are none, from the traffic statistics
- Live delta: the drive you are on against all earlier ones on that road

### Drives

- Every drive on a timeline, with a chart you can zoom down to the single recorded values
- A drive against your earlier ones on the same route
- Replay, with gauges for speed and engine speed
- Route analysis: how fast a planned route usually is, along the way and round the clock

### Vehicle data

From trackers that read the car (OBD or CAN), through Traccar:

- In a drive's chart: engine speed, coolant, throttle, engine load, fuel rate, 12 V, and alarms as marks
- Over weeks: fuel and refuelling, battery, odometer and distance to the next service, coolant and oil temperature, engine hours, number of trouble codes
- From sports files: heart rate, cadence, power, temperature

### Statistics

- Pulse: distance per day, time at each speed, records, your routine, and each trip against the weeks before
- Review of a month, a year or any other range, with the one before it for comparison

### Places

- Finds the spots a device stays at, and which of them are probably home and work
- Suggests a name for each; nothing is named until you tap
- Shows how long and how often you were there. Each user has their own places

### Sharing

- Links to a live device or a drive, for any user, with a time limit, a password and a switch for each thing the page shows
- The way to a place and the arrival time on a live link
- A drive as a picture or short video, as story, square or transparent sticker, drawn in the browser; device name, places and the map behind the line are switches, coordinates when switched on

### Import and export

- GPX, GeoJSON and Google Timeline into a device's history; what a file added can be taken out again
- A device or a drive as GPX

### Long histories

- GPS jumps are marked and kept out of tracks and statistics
- A thinned archive keeps the points a map needs and, for what lies between them, the highest and lowest of the car's values and every alarm, so a short coolant peak is not lost
- The raw positions stay beside it, unless you set a limit

### Backup and restore

- One script dumps the database, encrypted if you like; cron runs it
- A restore is checked beside the running database before it takes its place, and can be undone

### Users

- Accounts of its own or a login through Traccar (OpenID Connect), with devices granted per user

### Programs and AI assistants

- Access keys that can only read, for a described [HTTP API](docs/api.md) and an MCP server: drives, positions, time at places, usual speeds, how far you get in some minutes

## Documentation

See the [documentation site](https://kalabint.github.io/KalaMaps/) (source in [`docs/`](./docs/)):

- [Installation](docs/installation.md), with what it needs in memory and disk
- [Setup by an AI assistant](docs/agent-setup.md), with the pitfalls and the files behind them
- [Deployment](docs/deployment.md): HTTPS, environment, updating
- [Import tracks](docs/import.md)
- [Backups](docs/backups.md)
- [API and MCP](docs/api.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Data flow](docs/dataflow.md) and [design decisions](docs/design/index.md)

## Development

Setup, tests and conventions are in the [development guide](docs/development.md). Developed agent-assisted. Commit messages are kept plain (subject + body); see `.githooks/commit-msg`.

## License

KalaMaps is licensed under the **Apache License 2.0**. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
