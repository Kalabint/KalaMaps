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

This project is my try to be able to see all the data my Traccar server contains. It started in 2018 with my own Traccar server. The first predecessors started as a simple Leaflet page with a GeoServer backend, and the experimenting ended in KalaMaps. Because my Traccar DB already had quite a few datapoints in it (“the database must grow” is my motto), it is optimised for heavy use.

KalaMaps runs standalone or next to a Traccar server. Phones send to it directly with Traccar Client or OsmAnd, other apps and trackers through Traccar. GPX, GeoJSON and Google Timeline [files](docs/import.md) can be imported. It supports Traccar as data source and OIDC provider. The traffic statistics work best with high-frequency data: a position at least every 30 seconds while driving, ideally 1–5 Hz.

## Is it for you?

Yes, if you want to see all your tracks at once, however many years they go back.

No, if you want a travel diary with countries, cities and photos.

KalaMaps is under heavy development.

## Features

Comparing drives takes a few weeks of data, unless you bring your history along.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/live.png">
  <img alt="KalaMaps: a car followed live, the likely way ahead drawn in front of it" src="docs/screenshots/live-bright.png">
</picture>

**Live:** the line ahead is the route earlier drives took from there. The grey curve is the usual speed. Live delta counts the seconds won or lost and estimates how long that route will take you at your pace.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/drive.png">
  <img alt="KalaMaps: one drive on the map, its speed and engine values in a chart below" src="docs/screenshots/drive-bright.png">
</picture>

**Route analysis:** how fast a drive was at each point of its route compared with everything driven there, and at what times that route is usually driven. It also works for a route you plan, which needs your own OSRM routing server.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/heatmap.png">
  <img alt="KalaMaps: hexagons along the roads, coloured by speed, higher where more time was spent" src="docs/screenshots/heatmap-bright.png">
</picture>

**Traffic map:** the height is the time spent there. It can show a single hour of the day, or where braking is hard. Flow shows the speeds as moving strokes for each direction, Travel-time how far one gets from a point at those speeds. Also a heatmap of the tracks and a fog of war.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/replay.png">
  <img alt="KalaMaps: a drive played back, with the usual speeds on the road ahead" src="docs/screenshots/replay-bright.png">
</picture>

**Replay**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/review.png">
  <img alt="KalaMaps: distance, drives and days of one month" src="docs/screenshots/review-bright.png">
</picture>

**Review:** also the time at each place, and when you usually arrive there and leave.

- **Drives:** how long earlier drives on the same route took, and how many of them this one beat
- **Passes:** tap the map and get the drives that came past there
- **Pulse:** a device's day against its typical day, each trip against recent weeks
- **Car** (Teltonika tracker on OBD or CAN): Pulse adds the kilometres to the next service, the battery voltage of each day, parked and running, and the L/100 km of each refuel
- **Places:** found by KalaMaps, with a suggested name and a guess which one is Home and which Work
- **Sharing:** a live link can predict when you arrive at one of your places; a drive or a review goes out as a picture or video, a drive also as a GPX file
- **[API and MCP](docs/api.md):** an AI assistant can ask which drives went past a place, how fast a road usually is or how far one gets in a given time. The access key is read-only

## Plans

- Next: stabilise, fix bugs and simplify the code
- Not planned: photo integration, social features beyond sharing

## Quick Start

1 million stored positions need 1.6 GB of memory and 1.6 GB of disk, 29 million need 2.1 GB and 31 GB.

Ask your AI assistant to set it up:

> Set up KalaMaps on this machine. Follow https://github.com/Kalabint/KalaMaps/blob/main/docs/agent-setup.md

Or do it yourself:

```bash
git clone https://github.com/Kalabint/KalaMaps.git
cd KalaMaps
cp .env.template .env    # set KM_ADMIN_PASSWORD and POSTGRES_PASSWORD
docker compose up -d
```

Open `http://<your-host>:27155` and log in as `admin` with the `KM_ADMIN_PASSWORD` you set. Add your Traccar under **Settings → Connections** or a phone under **Settings → Devices**, or press **Try it with demo data**.

## Documentation

[kalabint.github.io/KalaMaps](https://kalabint.github.io/KalaMaps/)

## Development

Built on SvelteKit 2 (Svelte 5), DeckGL + MapLibre GL, PostgreSQL/PostGIS + H3 and Python services. Developed with AI agents. See the [development guide](docs/development.md).

## License

Apache License 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE).
