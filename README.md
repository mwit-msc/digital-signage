# MWIT Digital Signage

A Thai conditions and school schedule board for landscape displays. The server
renders 1920x1080 PNGs; the panel runs a small ES5 image player. A script-free,
server-rendered HTML board is also available.

## Run locally

```sh
cp .env.example .env
bun install
bun start
```

Local rendering uses installed Google Chrome on macOS, or
`CHROMIUM_PATH` for another installation. Docker includes Chromium:

```sh
docker compose up -d --build
```

Open http://localhost:3000. For clearly labelled sample layouts:

- http://localhost:3000/preview/campus: conditions board
- http://localhost:3000/preview/classroom: distant timetable
- http://localhost:3000/preview/walkway: approachable timetable

Preview data is separate from the live routes. Missing API credentials show
unavailable information rather than sample or zero readings.

## Configuration

| Variable | Purpose |
|---|---|
| `PORT` | HTTP port, default 3000 |
| `PUBLIC_URL` | Phone-reachable public origin encoded in QR codes |
| `IQAIR_KEY` | IQAir credential; without it AQI and PM2.5 come from Open-Meteo's CAMS model |
| `MWIT_LINK_API` | MWIT-Link origin, e.g. `https://api.mwit.link` |
| `MWIT_LINK_API_KEY` | Server-only system API key |
| `CHROMIUM_PATH` | Chrome/Chromium executable; supplied by Docker |
| `SIGNAGE_DEMO` | `true` explicitly enables labelled samples on live routes; default false |
| `DISPLAYS_FILE` | Optional alternative to `displays.json` |

`PUBLIC_URL=http://localhost:3000` works for laptop previews. Set it to a LAN or
public address reachable by phones before testing QR codes on a physical display.
After editing `.env`, recreate the container: `docker compose up -d --force-recreate`.

`displays.json` defines up to ten profiles. Each has `id`, `title`, `kind`
(`conditions` or `schedule`) and `profile` (`distance` or `walkway`).
Optional `detailUrl` overrides the generated QR destination. `mwitLinkUrl` adds
an authenticated MWIT-Link link to the mobile details page.

For a classroom-specific display, add the real `classroomId` UUID and a readable
`scopeLabel` to its configuration. The server requests the union of those IDs
via `classroom_ids`. Without IDs, schedule displays show school calendar events.
An optional `gradeLevel` filters grade-specific events on general displays.
The compose service mounts `displays.json`; restart it after configuration edits.

## Routes

| Route | Purpose |
|---|---|
| `/display/:id` | Minimal image player, polls every 30 seconds |
| `/display/:id/frame.png` | Latest server-generated PNG, shared between panels |
| `/board/:id` | Script-free HTML, refreshes every minute |
| `/render/:id` | Same HTML without automatic refresh |
| `/details/:id` | Mobile details with schedule and weather forecast |
| `/preview/:id` | Labelled HTML samples; add `?aqi=180&code=95` to try haze, rain or storm scenes |
| `/api/displays/:id/state` | Sanitized display data, no credentials |
| `/api/air-quality`, `/api/weather`, `/api/time` | Existing integration routes |
| `/health` | Process health, frame count, age and latest renderer failure |
| `/` | Live page: same board with a ticking clock, photo slideshow and refresh every minute |
| `/legacy` | Redirects to `/` |

## Photos

The school emblem (`static/assets/school.webp`) comes from mwit.ac.th and belongs
to Mahidol Wittayanusorn School. Campus photos by @mumnai_mwit live in `static/assets/campus` as 1920x1080 WebP,
already softened (`gblur=sigma=5` at 2880x1620, then downscaled) so panels do not
have to blur them.
Files named `day-*` show from 06:00 to 17:00 and `evening-*` for the rest of the
day. The live page changes photo every 30 seconds, rendered boards every 10
minutes. Restart the server after adding or removing files.

## Data and recovery

MWIT-Link is read at `GET {MWIT_LINK_API}/internal/signage/schedule` with
`Authorization: Bearer {MWIT_LINK_API_KEY}`. The adapter uses the actual
`timezone`, `week_start`, `week_end`, `events`, and `classrooms` response.
It polls once a minute and handles ETag/304. New snapshots replace the previous
one, so removed events do not linger. No request is sent before a key is configured.

Classroom cells use Bangkok day/bell times; cancelled or moved-out cells never
become the current class. Generic elective groups remain generic. Holiday,
term-break and special-schedule information remains visible. School snapshots
stop being current five minutes after the last successful check or at the end
of their week.

AQI is fetched at most every 30 minutes and weather every 15 minutes. Upstream
failures retain recent successful observations with a stale label. Observations
older than 90 minutes (AQI) or 45 minutes (weather) become unavailable. PM2.5 is
not inferred from a possibly non-PM2.5 AQI. Rain forecasts select the upcoming
six hours in Bangkok and can cross midnight.

The renderer serializes captures, coalesces requests and retains its last good
frame on failure. It uses a fresh browser context for each capture and recycles
Chromium every 60 frames. It can load only this app's local assets and executes
no dashboard JavaScript. Only configured display IDs can be rendered.

The player downloads and decodes a replacement before swapping images, retains
the last frame on failure, revokes old image URLs, and shows an overlay when the
frame is over two minutes old. It does not repeatedly reload the whole page.
A fully frozen panel browser still needs device/CMS-level relaunch; run a
multi-day test on the actual display. Native CMS image scheduling can use the
PNG route if the CMS supports refreshing remote images.

If a panel reloads or powers on while the server is unreachable, a service worker
shows the last working page instead of a browser error. Browsers only allow this
over HTTPS (or localhost), so point panels at an `https://` address.

## Checks

```sh
bun run test
```

Tests cover cache coalescing, retries, expiry, API authentication and ETags,
Bangkok midnight/bell boundaries, removed events, HTML escaping, actual PNG
capture, script-free HTML and player recovery with bounded image URLs. Browser
checks require Chrome/Chromium at the configured path.
