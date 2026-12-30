// GET /api/route?from=lat,lon&to=lat,lon[&heading=deg]&dev=<device id>
// A traffic-aware driving route from TomTom, behind hard caps so the free plan is never close to its limit.
//
// Set in the Cloudflare Pages dashboard (never in this repo):
//   TOMTOM_KEY  secret: the TomTom API key
//   QUOTA       D1 database binding: keeps the counters
//
// The app falls back to the free OSRM router whenever this answers anything but 200, so a cap, a missing
// setting or a TomTom outage only means "no traffic info", never a broken route.
//
// GET /api/route?status  → how much of the budget the last 24 hours used (no key involved).

const CAP_24H = 1000;    // TomTom's free plan: 2,500 a day. We stop at 40% of that, over ANY 24 hours.
const CAP_DEVICE = 25;   // per phone per day, so one person can't use up everyone's budget
const CAP_IP = 60;       // per network per day (phones can reset their id; networks can't)
const AREA = { s: 21.5, n: 27.5, w: 50.5, e: 57.5 };   // the UAE with a margin: nothing outside is routed
const MAX_KM = 400;

const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });
const no = (reason, status = 429) => json({ fallback: reason }, status);

function parseLL(s) {
  const m = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(s || '');
  if (!m) return null;
  const lat = +m[1], lon = +m[2];
  return lat > AREA.s && lat < AREA.n && lon > AREA.w && lon < AREA.e ? [lat, lon] : null;
}
function km([a, b], [c, d]) {
  const R = Math.PI / 180, x = (d - b) * R * Math.cos(((a + c) / 2) * R), y = (c - a) * R;
  return Math.hypot(x, y) * 6371;
}
async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].slice(0, 12).map((x) => x.toString(16).padStart(2, '0')).join('');
}

let tablesReady = false;
async function tables(db) {
  if (tablesReady) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS hits (hour INTEGER PRIMARY KEY, n INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS per (day TEXT NOT NULL, who TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, who))'),
  ]);
  tablesReady = true;
}
const hourNow = () => Math.floor(Date.now() / 3600e3);
async function used24h(db) {
  const r = await db.prepare('SELECT COALESCE(SUM(n), 0) AS used FROM hits WHERE hour > ?1').bind(hourNow() - 24).first();
  return (r && r.used) || 0;
}

// keep only what the app reads (smaller and faster to send)
function trim(j) {
  const r = j.routes && j.routes[0];
  if (!r || !r.legs || !r.legs[0]) return null;
  const s = r.summary || {};
  return {
    v: 1,
    summary: { len: s.lengthInMeters, dur: s.travelTimeInSeconds, delay: s.trafficDelayInSeconds || 0, free: s.noTrafficTravelTimeInSeconds },
    pts: r.legs[0].points.map((p) => [+p.longitude.toFixed(6), +p.latitude.toFixed(6)]),
    ins: ((r.guidance && r.guidance.instructions) || []).map((i) => ({
      i: i.pointIndex, t: i.travelTimeInSeconds, m: i.maneuver, st: i.street || '', rn: (i.roadNumbers || []).join(';'),
      sp: i.signpostText || '', ex: i.exitNumber || '', rx: i.roundaboutExitNumber || 0, a: i.turnAngleInDecimalDegrees || 0,
      j: i.junctionType || '', msg: i.message || '',
    })),
    sec: (r.sections || []).filter((x) => x.sectionType !== 'TRAVEL_MODE').map((x) => {
      const o = { k: x.sectionType, s: x.startPointIndex, e: x.endPointIndex };
      if (x.sectionType === 'SPEED_LIMIT') o.kmh = x.maxSpeedLimitInKmh;
      if (x.sectionType === 'LANES') o.lanes = (x.lanes || []).map((l) => ({ d: l.directions || [], f: l.follow || '' }));
      if (x.sectionType === 'TRAFFIC') Object.assign(o, { cat: x.simpleCategory || 'OTHER', mag: x.magnitudeOfDelay || 0, kmh: x.effectiveSpeedInKmh ?? null, delay: x.delayInSeconds || 0, id: x.eventId || '' });
      return o;
    }),
  };
}

export async function onRequestGet(ctx) {
  const { request, env } = ctx;
  const url = new URL(request.url);
  const db = env.QUOTA;

  if (url.searchParams.has('status')) {
    if (!db) return json({ ok: false, reason: 'QUOTA database not bound', key: !!env.TOMTOM_KEY });
    try { await tables(db); return json({ ok: !!env.TOMTOM_KEY, key: !!env.TOMTOM_KEY, used24h: await used24h(db), cap24h: CAP_24H, tomtomFreeDaily: 2500 }); }
    catch (e) { return json({ ok: false, reason: 'database error' }); }
  }

  const from = parseLL(url.searchParams.get('from')), to = parseLL(url.searchParams.get('to'));
  if (!from || !to) return no('outside the area', 400);
  if (km(from, to) > MAX_KM) return no('too far', 400);
  const dev = (url.searchParams.get('dev') || '').replace(/[^a-z0-9]/gi, '').slice(0, 32) || 'none';
  const hd = url.searchParams.get('heading');
  const heading = hd != null && /^\d{1,3}$/.test(hd) && +hd < 360 ? +hd : null;
  if (!env.TOMTOM_KEY || !db) return no('not configured', 503);   // never call TomTom without a counter

  // the same trip asked again within two minutes (refresh, a second phone in the car…) costs nothing
  const bucket = Math.floor(Date.now() / 120e3);
  const cacheKey = new Request(`https://route-cache.invalid/${from.map((x) => x.toFixed(4))}/${to.map((x) => x.toFixed(5))}/${heading == null ? '' : Math.round(heading / 30)}/${bucket}`);
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return new Response(hit.body, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-cache': 'hit' } });

  let ok = false;
  try {
    await tables(db);
    const day = new Date().toISOString().slice(0, 10);
    const ip = await sha((request.headers.get('cf-connecting-ip') || 'unknown') + day);   // hashed: no IPs stored
    const up = 'INSERT INTO per (day, who, n) VALUES (?1, ?2, 1) ON CONFLICT (day, who) DO UPDATE SET n = n + 1 RETURNING n';
    const [d, i] = await db.batch([db.prepare(up).bind(day, 'd:' + dev), db.prepare(up).bind(day, 'ip:' + ip)]);
    if (d.results[0].n > CAP_DEVICE || i.results[0].n > CAP_IP) return no('device limit');
    // count first, then check: two requests racing can both be refused, but never both let through past the cap
    await db.prepare('INSERT INTO hits (hour, n) VALUES (?1, 1) ON CONFLICT (hour) DO UPDATE SET n = n + 1').bind(hourNow()).run();
    if ((await used24h(db)) > CAP_24H) return no('daily limit');
    ok = true;
    if (Math.random() < 0.02) {   // tidy old rows now and then
      ctx.waitUntil(db.batch([
        db.prepare('DELETE FROM hits WHERE hour < ?1').bind(hourNow() - 48),
        db.prepare('DELETE FROM per WHERE day < ?1').bind(new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10)),
      ]).catch(() => {}));
    }
  } catch (e) {
    return no('counter unavailable', 503);   // can't count → don't call
  }
  if (!ok) return no('refused');

  const q = new URLSearchParams({
    key: env.TOMTOM_KEY, traffic: 'true', travelMode: 'car', routeType: 'fastest', instructionsType: 'text', language: 'en-GB',
    routeRepresentation: 'polyline', computeTravelTimeFor: 'all',
  });
  for (const s of ['traffic', 'lanes', 'speedLimit']) q.append('sectionType', s);
  if (heading != null) q.set('vehicleHeading', String(heading));
  const tt = `https://api.tomtom.com/routing/1/calculateRoute/${from.join(',')}:${to.join(',')}/json?${q}`;
  try {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 10000);
    const res = await fetch(tt, { signal: ctl.signal });
    clearTimeout(timer);
    if (!res.ok) return no('tomtom ' + res.status, 502);   // never pass TomTom's error text on: it could echo the request
    const body = trim(await res.json());
    if (!body) return no('no route', 502);
    const text = JSON.stringify(body);
    ctx.waitUntil(cache.put(cacheKey, new Response(text, { headers: { 'content-type': 'application/json', 'cache-control': 'max-age=120' } })));
    return new Response(text, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  } catch (e) {
    return no('tomtom unreachable', 502);
  }
}
