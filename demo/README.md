# Demo stack

A complete KalaMaps with four simulated people, their cars and two taxis, no Traccar needed. From the
repository root:

```bash
docker compose -p kalamaps_demodata -f docker-compose.yml -f demo/docker-compose.demo.yml up -d --build
```

Open `http://<your-host>:27195`, log in as `demo` / `kalamaps-demo`. The login is public:
keep the demo off the internet.

A KalaMaps without any device offers the same without this stack: **Try it with demo data** (administrators) loads the last ten weeks of the four, ready thinned and without their live part, and 3 days of two taxis, which then go on live; **Remove demo data** takes them out.

## What you see

| Device | Who | Tracker sends |
|--------|-----|---------------|
| Early shift | early shift, long day trips at weekends | ignition, volts, rpm, throttle, load, coolant |
| Office | office job | ignition and volts |
| Apprentice | short ways, school days | ignition, volts, rpm, load, coolant |
| Retired | shopping, visits, leisure | ignition and volts |
| Taxi 1, Taxi 2 | on the road day and night, the same loop of 11 hours, the second 3 hours later | ignition, volts, rpm, throttle, load, coolant |

They are simulated: nobody in them exists. When and why they drive follows the Swiss travel
survey (Mikrozensus Mobilität und Verkehr 2021, BFS/ARE).
The taxis' rides follow the taxi records of Porto (ECML PKDD 2015 data set, UCI 339), their
drivers' hours the Swiss rules for professional drivers (ARV 2). `people/` holds 26 weeks of each,
in local time, and the taxis' loop (`demo_people.py` reads them). The first start lays them on the calendar so
that they end with the current week: what lies behind now arrives first, the rest goes on
live, each fix at its time. After the last week the files start over, the taxis' loop after each round. The Monday they are
laid on is part of each device's identifier, so a restart continues where it stopped. The
data has tunnels, parking garages, jumps and scatter. A parked car reports only now and
then, so the device list can show it as last seen a while ago. The four are parked most of
the time; the taxis drive a loop
without the waits of a real taxi, so that something always moves.

The first start fills in stages (measured on 12 cores with a load above 25 from other work):
the positions are in after about 3 minutes, tracks and drives are complete after about 13, the
H3 speed statistics after about 20. Those times are of the four people alone; the taxis,
with 3 days of history, add 0.7 million fixes, not timed.

Places are added where the four rest and work, when their devices are first added, each named
after its device ("Home · Apprentice"). A later start gives a place there that is called just
"Home" or "Work" the device's name too. The taxis have no places.

A demo that holds other devices keeps them: start it as above, the four and the taxis are
added beside them. Delete the ones that get no more fixes in Settings > Stored data.

## Stop and remove

```bash
docker compose -p kalamaps_demodata -f docker-compose.yml -f demo/docker-compose.demo.yml stop
docker compose -p kalamaps_demodata -f docker-compose.yml -f demo/docker-compose.demo.yml down -v   # deletes the demo's database
```

## Settings

Set in the shell, or in a `.env` at the repository root:

- `DEMO_DAYS` (default 182, all 26 weeks): load less history. It never reaches back before
  the Monday the files are laid on.
- `DEMO_PORT` (default 27195): the web port.

The two subnets in `docker-compose.demo.yml` are fixed; change them there if they are taken.
Nothing else is read from a real installation's `.env`, and the database is a volume of its own.

## The ready archive

`archive.xz` is what **Try it with demo data** loads: the thinned positions of the last
11 weeks of the four in `people/` and the taxis' loop.
`python demo/make_loop.py <a day of a taxi>` makes `people/taxi.csv.gz`, that loop, from a
simulated day. After a change of the thinning rules, make it again against an
empty database with PostGIS, from the repository root:

```bash
POSTGRES_HOST=<host> POSTGRES_USER=<user> POSTGRES_PASSWORD=<password> KM_DB=<empty database> python demo/make_archive.py
```

It needs the Python packages of `requirements-dev.txt`.

## Data

Simulated. Roads and places (c) OpenStreetMap contributors, ODbL 1.0.
