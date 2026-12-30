# Last Call — compass to the nearest liquor store / club / bar

A static PWA (no build step, no backend, no API keys). Open it on a phone, tap
**Start compass**, and the arrow points at the nearest place with its name and
straight-line distance. Modes: **Liquor**, **Clubs** (nightclubs), **Bars**.

Views (••• menu, top right — tap it, or press and slide straight onto an option): **Compass** (Apple-style dial + arrow), **Finder** (one big
arrow; the screen turns green when you face the place), **Waypoint** (game-style 3D map with a pink
route, drawn with MapLibre GL + OpenFreeMap vector tiles; routes from routing.openstreetmap.de / OSRM).
The Waypoint map supports pan / pinch / rotate / tilt with a Re-center button, turn-by-turn banner, time / distance /
arrival time, Walk / Drive, tap a marker to go there, and long-press to drop a pin ("Go Here" or "Save as Home").

**Home** tab: points to your nearest saved home. Add homes via ••• → Homes… (address search via Photon/komoot,
current location) or by long-pressing the map. Homes are stored only on the device.

## Driving navigation (Waypoint view)
- **Snapped to the road:** each GPS fix is matched to the route, and between fixes the arrow keeps rolling forward at your
  speed, so it glides along the road instead of jumping. While driving, the map turns with the road, not the phone.
- **Turn-by-turn:** voice prompts (heads-up ~25 s before a turn, then the instruction itself, with "then…" for back-to-back
  turns), lane arrows where some lanes are wrong for the turn, exit numbers and road signs, English road names
  (learned from the map labels and remembered for offline use), speedometer, ETA from per-road speeds.
- **Rerouting:** off the route for 3 s → new route (at most every 6 s). The destination stays fixed while you drive.
- **Wrong direction:** GPS can't tell which lane you're in (it's off by 3–30 m), but once you're moving its direction of
  travel is reliable. If you're driving against the route — the other carriageway of a divided road, a ramp the wrong
  way — for ~2 s (direction smoothed over a few fixes), it says WRONG DIRECTION and reroutes, even when the route line is
  close enough to look like a match. A route that doubles back (U-turn) matches the side going your way. Reroutes tell
  the router which way you're facing, so the new route starts on your side of the road.
- **Limits:** routes come from the free OSRM servers: no live traffic, no speed limits, no police or hazard reports.
  Real-time traffic needs a paid or key-based API (e.g. TomTom, Mapbox, HERE).

## Homes
••• → Homes. Search your building, community or street (Photon / OpenStreetMap, results near you first; you can also
paste coordinates or a Google/Apple Maps link), then drag the small map so the pin sits on your door, name it, Save.
"Use My Current Location" opens the same screen at your position. ⓘ on a home edits, moves or deletes it.

## Compass access (iPhone)
iOS asks for Motion & Orientation access and a Home Screen app forgets it when closed. The app remembers you allowed it
and asks again on your first tap after each launch (no dialog when iOS still holds the grant). Until the compass is
live, a "Compass is off · Turn On" chip shows on every view.

## Traffic (TomTom), capped so it never costs anything
Driving routes come from TomTom with live traffic when available: ETA includes traffic, the route avoids jams, jams are drawn
on the route line (amber → red), "Heavy traffic in 400 metres" is spoken, and the speed limit shows next to your speed
(red when you're over). Lanes, exits and signs come from TomTom too. Walking, offline, and anything over a cap use the free
OSRM router exactly as before.

How the free plan is protected (`functions/api/route.js`, a Cloudflare Pages Function):
- The key lives only in Cloudflare (Settings → Variables and Secrets → `TOMTOM_KEY`, a secret). Never in this repo.
  For local testing it goes in `.dev.vars` (git-ignored).
- Every TomTom request is counted in a D1 database (binding `QUOTA`, database `last-call-quota`) **before** it's made.
  Over **1,000 in any 24 hours** (TomTom's free plan is 2,500/day), more than 25 per phone or 60 per network per day,
  or if the counter can't be reached, the server refuses and the app uses OSRM. Without a card on the TomTom account
  there is nothing to charge in any case.
- The same trip asked twice within 2 minutes is answered from Cloudflare's cache and not counted.
- The phone adds its own limits: at most 20 a day, traffic refreshed every 5 minutes while driving, quick reroutes
  after a wrong turn use OSRM.
- Usage: open `/api/route?status` on the site (shows `used24h` and `cap24h`, never the key).

Local test: `npx wrangler pages dev dist --d1 QUOTA=local-quota --compatibility-date 2026-05-01` from a folder with
`functions/`, `dist/` and `.dev.vars`.

Address search uses Photon as you type; when Photon is down, tapping Search uses OpenStreetMap's Nominatim instead
(their rules allow submitted searches only, not search-as-you-type).

## Landscape = minimap
Turn the phone on its side (e.g. in a car mount) and any view becomes a full-screen, game-style minimap: flat heading-up
map at street level, tilted forward (you low on screen, the road ahead filling it), no labels, route line (with traffic), waypoint marker (pinned to the rim when it's off the map),
a north marker riding the rim, next turn with lane arrows, destination with distance/time, speed and speed limit. The screen stays on. Turning back restores the view you were in.

## Offline
- App, map library and UAE places are stored on the device on first visit; compass, finder and distances need no signal.
- Map tiles you've seen are cached automatically (up to ~4,000), and ••• → **Save Map Offline** stores everything within
  15 km of you (~330 tiles, ~16 MB).
- The last 6 routes are kept, so a trip you started keeps turn-by-turn without signal. New routes need a connection.

## How it's accurate
- **Distance & bearing:** Vincenty on the WGS-84 ellipsoid (matches GeographicLib to < 1 mm).
- **Heading:** iOS `webkitCompassHeading` / Android `deviceorientationabsolute`, corrected
  from magnetic to **true north** with the WMM2025 model (`vendor/magvar.js`, ~+2.2° in the UAE),
  smoothed and adjusted for screen rotation. Vibrates (Android) when you face the target.
- **Places:** `data/uae.json` is bundled (≈95 liquor stores, 42 clubs, 300 bars in the UAE: MMI,
  African + Eastern, Spinneys, High Spirits, Barracuda…), so the UAE works instantly and offline.
  Live OpenStreetMap lookups add anything newer and cover the rest of the world.
  Missing a place? Open **Nearby → Add at my spot** (saved on that phone).

Real-world limits: GPS is ±3–10 m outdoors (shown in the top chip), phone compasses drift
near metal/cars (the app prompts a figure-8 calibration on iOS), and the place is only as
good as OpenStreetMap's map data.

## Deploy (must be HTTPS: browsers block GPS and compass otherwise)
Upload the folder as-is to any static host:
- **Netlify:** drag the folder onto app.netlify.com/drop, or `npx netlify-cli deploy --prod --dir .`
- **Vercel:** `npx vercel --prod`
- **Cloudflare Pages / GitHub Pages:** publish the repo root.

`scripts/` isn't needed at runtime. After changing any file, bump `VERSION` in `sw.js`
so installed copies update.

## Install on phones
- **iPhone (Safari):** Share → Add to Home Screen. First launch: allow Location and Motion.
- **Android (Chrome):** menu → Install app / Add to Home screen.

## Maintenance
- Release: commit and push to GitHub. Cloudflare Pages builds and publishes automatically
  (Build command `python3 scripts/build-site.py`, output directory `dist`). The build copies only the app's files and
  stamps `sw.js` with a fingerprint, so installed apps notice every change: they check on launch and whenever they come
  back to the foreground, then reload into the new version. Manual fallback: `./deploy.sh`, then upload `dist/`.
- Refresh UAE data (three sources, merged so each place appears once):
  1. `pip install duckdb` (once), then `python3 scripts/fetch-overture.py`: nightlife and liquor candidates from
     Overture Maps (Meta, Microsoft, Foursquare… open data) with their emirate → `scripts/raw/overture.json`.
     This is where most clubs and hotel bars come from; OpenStreetMap only knows a fraction of them.
  2. `python3 scripts/build-uae-data.py` (downloads OpenStreetMap; `--offline` reuses `scripts/raw/`), then commit and push.
  Official lists go in `curation.json` under `add` (today: the 11 Spinneys Liquor branches from spinneysauh.com/stores;
  Dubai Spinneys don't sell alcohol). Overture's broad categories get extra rules: "lounges" need a sign of alcohol
  (a bar/sky/club name, a hotel address, a bar category), dance schools, airline lounges, companies and low-confidence
  listings are dropped, and brand names count only on shops (not "Barracuda Diving Center").
  The OpenStreetMap step applies automatic rules (smoke shops, juice/karak/shisha,
  barber "saloons", hotel pool bars, airport duty free, unnamed bars, Sharjah — a dry emirate), then the hand fixes in
  `scripts/curation.json` (exclusions and re-categorisations, each with a reason), then merges duplicate pins.
  `scripts/curation-report.txt` lists every candidate and why it was kept or dropped — read it after a refresh and add
  new fixes to `curation.json`. Dropped ids ship in `data/uae.json` as `exclude`, and `app.js` applies the same rules to
  live lookups, so nothing removed here can come back.
- Regenerate icons: `python3 scripts/make-icons.py`.
- Desktop testing: `python3 -m http.server`, then open `/?at=25.08,55.14&heading=30`.

Map data © OpenStreetMap contributors (ODbL). Places also © Overture Maps Foundation (CDLA-Permissive-2.0). WMM2025 via `magvar` (MIT).
