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
- Refresh UAE data: `python3 scripts/build-uae-data.py`, then commit and push.
  It downloads each emirate separately (`scripts/raw/`), applies automatic rules (smoke shops, juice/karak/shisha,
  barber "saloons", hotel pool bars, airport duty free, unnamed bars, Sharjah — a dry emirate), then the hand fixes in
  `scripts/curation.json` (exclusions and re-categorisations, each with a reason), then merges duplicate pins.
  `scripts/curation-report.txt` lists every candidate and why it was kept or dropped — read it after a refresh and add
  new fixes to `curation.json`. Dropped ids ship in `data/uae.json` as `exclude`, and `app.js` applies the same rules to
  live lookups, so nothing removed here can come back.
- Regenerate icons: `python3 scripts/make-icons.py`.
- Desktop testing: `python3 -m http.server`, then open `/?at=25.08,55.14&heading=30`.

Map data © OpenStreetMap contributors (ODbL). WMM2025 via `magvar` (MIT).
