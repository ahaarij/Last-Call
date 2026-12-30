/* Last Call — a compass that points at the nearest liquor store / club / bar.
 *
 * Heading:  iOS  → DeviceOrientationEvent.webkitCompassHeading (magnetic)
 *           Android → 'deviceorientationabsolute' alpha (magnetic)
 *           both corrected to TRUE north with the WMM2025 declination model,
 *           and for screen rotation.
 * Distance/bearing: Vincenty inverse on the WGS-84 ellipsoid (mm-level).
 * Places: bundled UAE dataset (instant, offline) + live OpenStreetMap
 *         Overpass lookups (anywhere in the world) + places you add yourself.
 */
(() => {
  'use strict';

  // ---------- config ----------
  const MODES = {
    liquor: {
      label: 'liquor store', plural: 'Liquor stores',
      q: (a) => `nwr["shop"~"^(alcohol|wine|liquor|spirits)$"](${a});` +
                `nwr["shop"]["name"~"liquor|cellar|African ?(\\\\+|&|and) ?Eastern|High Spirit|Barracuda|^MMI",i](${a});`,
    },
    club: { label: 'nightclub', plural: 'Clubs', q: (a) => `nwr["amenity"="nightclub"](${a});` },
    bar:  { label: 'bar', plural: 'Bars', q: (a) => `nwr["amenity"~"^(bar|pub|biergarten)$"](${a});` },
    home: { label: 'home', plural: 'Homes', local: true },
  };
  const OVERPASS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  ];
  const BUNDLE_BOX = { s: 22.6, n: 26.1, w: 51.5, e: 56.4 }; // UAE (+ borders) covered by data/uae.json
  const RADII = [3000, 10000, 30000, 80000];
  const LS = (k) => `lastcall:${k}`;

  // ---------- state ----------
  const S = {
    mode: localStorage.getItem(LS('mode')) || 'liquor',
    pos: null,              // {lat, lon, acc, alt, at, course, speed}
    decl: 0, declAt: null,
    magHeading: null, headingAt: 0, headingSrc: null, compassAcc: null,
    screenAngle: 0,
    places: { liquor: new Map(), club: new Map(), bar: new Map(), home: new Map() },
    custom: null,           // a dropped pin you chose to go to
    pin: null,
    travel: localStorage.getItem(LS('travel')) || 'auto',
    live: {},               // mode -> {center, radius, at, loading, failAt, exhausted}
    pinned: null,           // place id or null (auto = nearest)
    target: null,           // {place, dist, bearing}
    ranked: [],
    started: false,
    aligned: false,
    geoError: null,
    view: localStorage.getItem(LS('view')) || 'compass',
    haptics: localStorage.getItem(LS('haptics')) !== '0',
  };
  if (!MODES[S.mode]) S.mode = 'liquor';

  const $ = (id) => document.getElementById(id);
  const el = {
    body: document.body, seg: document.querySelector('.seg'), compass: $('compass'), dialRot: $('dialRot'), ticks: $('ticks'), labels: $('labels'), cArrow: $('cArrow'),
    big: $('big'), distNum: $('distNum'), distUnit: $('distUnit'), name: $('placeName'),
    dirLine: $('dirLine'), addrLine: $('addrLine'), coords: $('coords'), hint: $('hint'), go: $('goBtn'),
    overlay: $('startOverlay'), start: $('startBtn'), startNote: $('startNote'),
    sheet: $('sheet'), backdrop: $('sheetBackdrop'), list: $('list'), listBtn: $('listBtn'),
    sheetTitle: $('sheetTitle'), autoBtn: $('autoBtn'), addForm: $('addForm'), addName: $('addName'),
    settingsBtn: $('settingsBtn'), settingsSheet: $('settingsSheet'), settingsScrim: $('settingsScrim'),
    viewList: $('viewList'), hapticsToggle: $('hapticsToggle'), menu: $('menu'), menuCatcher: $('menuCatcher'), menuHomes: $('menuHomes'),
    finder: $('finder'), fName: $('fName'), fSub: $('fSub'), fDist: $('fDist'), fDir: $('fDir'), fArrow: $('fArrow'),
    gView: $('game'), gMap: $('gMap'), mmNorth: $('mmNorth'), mmTurn: $('mmTurn'), mmTurnIcon: $('mmTurnIcon'), mmTurnDist: $('mmTurnDist'),
    mmDest: $('mmDest'), mmDot: $('mmDot'), mmName: $('mmName'), mmDist: $('mmDist'), mmSpeed: $('mmSpeed'), gTag: $('gTag'), gName: $('gName'), gDist: $('gDist'), gStatus: $('gStatus'),
    gEdge: $('gEdge'), gEdgeDist: $('gEdgeDist'), gRecenter: $('gRecenter'),
    gTurn: $('gTurn'), gTurnIcon: $('gTurnIcon'), gTurnDist: $('gTurnDist'), gTurnRoad: $('gTurnRoad'),
    gTurnSign: $('gTurnSign'), gLanes: $('gLanes'), gThen: $('gThen'), gThenIcon: $('gThenIcon'),
    gSpeed: $('gSpeed'), gSpeedNum: $('gSpeedNum'), gLimit: $('gLimit'), gLimitNum: $('gLimitNum'), mmLanes: $('mmLanes'), mmLimit: $('mmLimit'), gTT: $('gTT'), gVoice: $('gVoice'), menuOffline: $('menuOffline'), menuOfflineSub: $('menuOfflineSub'),
    toast: $('toast'), motionChip: $('motionChip'), motionText: $('motionText'), motionBtn: $('motionBtn'), homeList: $('homeList'), homeName: $('homeName'), homeSearch: $('homeSearch'),
    homeResults: $('homeResults'), homeHere: $('homeHere'), homeHereMeta: $('homeHereMeta'), homeClear: $('homeClear'), homeCancel: $('homeCancel'),
    homesBack: $('homesBack'), homesBackSpacer: $('homesBackSpacer'), homeSave: $('homeSave'), homesClose: $('homesClose'), homesScroll: $('homesScroll'),
    homeBrowse: $('homeBrowse'), homeFind: $('homeFind'), homeEdit: $('homeEdit'), homesEmpty: $('homesEmpty'), pickMap: $('pickMap'),
    nameChips: $('nameChips'), editAddr: $('editAddr'), editMeta: $('editMeta'), homeDeleteWrap: $('homeDeleteWrap'), homeDelete: $('homeDelete'),
    settingsTitle: $('settingsTitle'),
    pinSheet: $('pinSheet'), pinScrim: $('pinScrim'), pinMeta: $('pinMeta'), pinGo: $('pinGo'),
    pinHomeForm: $('pinHomeForm'), pinHomeName: $('pinHomeName'),
  };



  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
                (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  // ---------- geodesy ----------
  const RAD = Math.PI / 180, DEG = 180 / Math.PI;
  const norm360 = (a) => ((a % 360) + 360) % 360;
  const shortest = (a) => ((a % 360) + 540) % 360 - 180; // → (-180, 180]

  // Vincenty inverse (WGS-84). Returns {dist metres, bearing degrees true}.
  function vincenty(lat1, lon1, lat2, lon2) {
    const a = 6378137, f = 1 / 298.257223563, b = a * (1 - f);
    const L = (lon2 - lon1) * RAD;
    const U1 = Math.atan((1 - f) * Math.tan(lat1 * RAD));
    const U2 = Math.atan((1 - f) * Math.tan(lat2 * RAD));
    const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1), sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);
    let λ = L, λp, iter = 0, sinσ, cosσ, σ, cos2α, cos2σm, sinλ, cosλ;
    do {
      sinλ = Math.sin(λ); cosλ = Math.cos(λ);
      const t1 = cosU2 * sinλ, t2 = cosU1 * sinU2 - sinU1 * cosU2 * cosλ;
      sinσ = Math.sqrt(t1 * t1 + t2 * t2);
      if (sinσ === 0) return { dist: 0, bearing: 0 };
      cosσ = sinU1 * sinU2 + cosU1 * cosU2 * cosλ;
      σ = Math.atan2(sinσ, cosσ);
      const sinα = cosU1 * cosU2 * sinλ / sinσ;
      cos2α = 1 - sinα * sinα;
      cos2σm = cos2α !== 0 ? cosσ - 2 * sinU1 * sinU2 / cos2α : 0;
      const C = f / 16 * cos2α * (4 + f * (4 - 3 * cos2α));
      λp = λ;
      λ = L + (1 - C) * f * sinα * (σ + C * sinσ * (cos2σm + C * cosσ * (-1 + 2 * cos2σm * cos2σm)));
    } while (Math.abs(λ - λp) > 1e-12 && ++iter < 200);
    if (iter >= 200) return haversine(lat1, lon1, lat2, lon2);
    const uSq = cos2α * (a * a - b * b) / (b * b);
    const A = 1 + uSq / 16384 * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
    const B = uSq / 1024 * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));
    const Δσ = B * sinσ * (cos2σm + B / 4 * (cosσ * (-1 + 2 * cos2σm * cos2σm) -
      B / 6 * cos2σm * (-3 + 4 * sinσ * sinσ) * (-3 + 4 * cos2σm * cos2σm)));
    const dist = b * A * (σ - Δσ);
    const brg = Math.atan2(cosU2 * sinλ, cosU1 * sinU2 - sinU1 * cosU2 * cosλ) * DEG;
    return { dist, bearing: norm360(brg) };
  }
  function haversine(lat1, lon1, lat2, lon2) {
    const φ1 = lat1 * RAD, φ2 = lat2 * RAD, dφ = φ2 - φ1, dλ = (lon2 - lon1) * RAD;
    const h = Math.sin(dφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
    const dist = 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
    const brg = Math.atan2(Math.sin(dλ) * Math.cos(φ2), Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ)) * DEG;
    return { dist, bearing: norm360(brg) };
  }
  // cheap planar approximation, only for pre-sorting candidates
  const approx = (p, q) => {
    const x = (q.lon - p.lon) * Math.cos((p.lat + q.lat) / 2 * RAD), y = q.lat - p.lat;
    return Math.sqrt(x * x + y * y) * 111195;
  };

  const CARD = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const cardinal = (b) => CARD[Math.round(norm360(b) / 22.5) % 16];

  function fmtDist(m) {
    if (m < 1000) return [String(Math.round(m)), 'm'];
    if (m < 10000) return [(m / 1000).toFixed(2), 'km'];
    if (m < 100000) return [(m / 1000).toFixed(1), 'km'];
    return [String(Math.round(m / 1000)), 'km'];
  }

  // ---------- places ----------
  // Same rules as scripts/build-uae-data.py, so live lookups can't bring back what the
  // hand-checked bundle threw out (smoke shops, juice bars, barber "saloons", pool bars…).
  const JUNK = /\bsmok(e|ers?|ing)\b|tobacco|vape|shisha|sheesha|hookah|juice|lassi|karak|\btea\b|coffee|saloon|salon|barber|snack|bakery|duty\s*free|tax\s*free|immigration|swimming|office|school|masjid|mosque|clinic|pharmacy|pool\s*(bar|deck)|poolbar/i;
  const CURATED = { exclude: new Set(), owner: new Map() }; // owner: OSM id -> the mode the bundle files it under
  function acceptable(mode, p) {
    if (p.src !== 'live') return true;
    if (CURATED.exclude.has(p.id)) return false;
    const owner = CURATED.owner.get(p.id);
    if (owner && owner !== mode) return false;          // e.g. a liquor store someone tagged as a bar
    if (JUNK.test(p.name + ' ' + (p.tagText || ''))) return false;
    if (p.unnamed && mode !== 'liquor') return false;   // an unnamed "bar" could be anything
    return true;
  }
  function addPlace(mode, p) {
    if (!acceptable(mode, p)) return;
    const m = S.places[mode];
    const old = m.get(p.id);
    if (old && p.src === 'bundle' && old.src !== 'bundle') {
      // bundle arrived after a cached live copy: keep the bundle's checked name/address
      m.set(p.id, { ...old, name: p.name, addr: p.addr || old.addr, hours: old.hours || p.hours });
      return;
    }
    if (old && old.src === 'bundle' && p.src === 'live') {
      // live data may have fresher hours, but the bundle's name/category were hand-checked
      m.set(p.id, { ...old, hours: p.hours || old.hours });
      return;
    }
    m.set(p.id, p);
  }

  async function loadBundle() {
    try {
      const res = await fetch('data/uae.json');
      const d = await res.json();
      for (const id of d.exclude || []) CURATED.exclude.add(id);
      for (const mode of Object.keys(MODES)) for (const r of d[mode] || []) CURATED.owner.set(r[5], mode);
      // drop anything already cached from an older, unfiltered lookup
      for (const mode of Object.keys(MODES)) {
        for (const [id, p] of S.places[mode]) if (!acceptable(mode, p)) S.places[mode].delete(id);
      }
      for (const mode of Object.keys(MODES)) {
        for (const [lat, lon, name, addr, hours, id] of d[mode] || []) {
          addPlace(mode, { id, lat, lon, name, addr, hours, src: 'bundle' });
        }
      }
    } catch (e) { console.warn('bundle', e); }
  }

  function loadSaved() {
    for (const mode of Object.keys(MODES)) {
      try {
        const live = JSON.parse(localStorage.getItem(LS(`live:${mode}`)) || 'null');
        if (live) {
          for (const p of live.places) addPlace(mode, p);
          S.live[mode] = { center: live.center, radius: live.radius, at: live.at, cached: true };
        }
      } catch {}
      for (const p of mine(mode)) addPlace(mode, p);
    }
  }
  const mine = (mode) => { try { return JSON.parse(localStorage.getItem(LS(`mine:${mode}`)) || '[]'); } catch { return []; } };

  const inBundle = (p) => p && p.lat >= BUNDLE_BOX.s && p.lat <= BUNDLE_BOX.n && p.lon >= BUNDLE_BOX.w && p.lon <= BUNDLE_BOX.e;

  function parseOverpass(json, mode) {
    const out = [];
    for (const e of json.elements || []) {
      const t = e.tags || {};
      const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
      if (lat == null) continue;
      if (t.disused || t['disused:amenity'] || t['disused:shop']) continue;
      const real = (t['name:en'] || t['brand:en'] || t.name || t.brand || '').trim();
      const name = real || MODES[mode].label.replace(/^./, (c) => c.toUpperCase());
      const tagText = [t.name, t['name:en'], t.brand, t.operator].filter(Boolean).join(' ');
      const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
      const addr = [t['addr:place'] || t['addr:suburb'], street, t['addr:city']].filter(Boolean).join(', ');
      out.push({ id: e.type[0] + e.id, lat: +lat.toFixed(6), lon: +lon.toFixed(6), name, addr, hours: t.opening_hours || '', src: 'live',
                 ...(real ? {} : { unnamed: true }), ...(tagText ? { tagText } : {}) });
    }
    return out;
  }

  let goodEndpoint = 0;
  async function overpass(query, timeoutMs) {
    let lastErr;
    for (let i = 0; i < OVERPASS.length; i++) {
      const idx = (goodEndpoint + i) % OVERPASS.length;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const res = await fetch(OVERPASS[idx], {
          method: 'POST', body: 'data=' + encodeURIComponent(query), signal: ctl.signal,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        });
        const text = await res.text();
        if (!res.ok || text.trimStart()[0] !== '{') throw new Error('HTTP ' + res.status);
        const json = JSON.parse(text);
        if (json.remark && /error|timed out/i.test(json.remark)) throw new Error(json.remark);
        goodEndpoint = idx;
        return json;
      } catch (e) { lastErr = e; }
      finally { clearTimeout(timer); }
    }
    throw lastErr;
  }

  function needLive(mode) {
    if (MODES[mode].local) return false;
    const L = S.live[mode], p = S.pos;
    if (!p || !navigator.onLine) return false;
    if (L?.loading) return false;
    if (L?.failAt && Date.now() - L.failAt < 30000) return false;
    if (!L || L.cached) return true;
    const moved = approx(L.center, p);
    if (L.exhausted) return moved > 20000;
    if (inBundle(p)) return moved > L.radius / 2;
    // outside the bundle: the nearest result is trustworthy only while it lies inside the searched circle
    const nearest = S.mode === mode && S.ranked[0] ? S.ranked[0].dist : Infinity;
    return moved + nearest > L.radius;
  }

  async function fetchLive(mode) {
    const p = { lat: S.pos.lat, lon: S.pos.lon };
    const L = (S.live[mode] = { ...(S.live[mode] || {}), loading: true });
    render.status();
    const radii = inBundle(p) ? [5000] : RADII;
    try {
      let found = [], radius = 0;
      for (const r of radii) {
        radius = r;
        const area = `around:${r},${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
        const q = `[out:json][timeout:25];(${MODES[mode].q(area)});out center tags;`;
        const json = await overpass(q, r > 20000 ? 30000 : 15000);
        found = parseOverpass(json, mode);
        if (found.length) break;
      }
      for (const pl of found) addPlace(mode, pl);
      S.live[mode] = { center: p, radius, at: Date.now(), exhausted: !found.length && !inBundle(p) };
      try { localStorage.setItem(LS(`live:${mode}`), JSON.stringify({ center: p, radius, at: Date.now(), places: found.slice(0, 400) })); } catch {}
    } catch (e) {
      console.warn('overpass', e);
      S.live[mode] = { ...L, loading: false, failAt: Date.now() };
    }
    S.live[mode].loading = false;
    recompute();
  }

  // ---------- ranking ----------
  function recompute() {
    const p = S.pos;
    if (!p) { render.all(); return; }
    const places = [...S.places[S.mode].values()];
    const pre = places.map((pl) => [approx(p, pl), pl]).sort((a, b) => a[0] - b[0]).slice(0, Math.max(15, S.listMax || 0));   // the list can ask for more
    S.ranked = pre.map(([, pl]) => ({ place: pl, ...vincenty(p.lat, p.lon, pl.lat, pl.lon) }))
                  .sort((a, b) => a.dist - b.dist);
    let t = null;
    if (S.custom) t = { place: S.custom, ...vincenty(p.lat, p.lon, S.custom.lat, S.custom.lon) };
    else if (S.pinned) {
      const pl = S.places[S.mode].get(S.pinned);
      if (pl) t = { place: pl, ...vincenty(p.lat, p.lon, pl.lat, pl.lon) };
      else S.pinned = null;
    }
    let auto = S.ranked[0] || null;
    const prevId = S.autoId && S.autoId.mode === S.mode ? S.autoId.id : null;
    if (!t && auto && prevId && auto.place.id !== prevId) {
      const pl = S.places[S.mode].get(prevId);
      const prev = pl && { place: pl, ...vincenty(p.lat, p.lon, pl.lat, pl.lon) };
      const driving = S.view === 'game' && (p.speed || 0) > 2;
      // while driving the map, stay with the place you're being routed to (a nav app doesn't swap destinations on you)
      if (prev && (driving || prev.dist - auto.dist < Math.max(20, prev.dist * 0.05))) auto = prev;
    }
    if (!t && auto) S.autoId = { mode: S.mode, id: auto.place.id };
    S.target = t || auto;
    if (needLive(S.mode)) fetchLive(S.mode);
    render.all();
  }

  // ---------- location ----------
  let geoWatch = null;
  function startGeo() {
    if (!('geolocation' in navigator)) { S.geoError = 'This browser has no location support.'; render.all(); return; }
    const sim = new URLSearchParams(location.search).get('at'); // testing: ?at=25.2048,55.2708
    if (sim) {
      const [lat, lon] = sim.split(',').map(Number);
      onPos({ coords: { latitude: lat, longitude: lon, accuracy: 5, altitude: 0, heading: null, speed: 0 }, timestamp: Date.now() });
      return;
    }
    if (geoWatch != null) return;
    geoWatch = navigator.geolocation.watchPosition(onPos, onGeoErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  }
  function onPos(pos) {
    const c = pos.coords;
    // ignore a much worse fix that arrives right after a good one (cell/wifi fallback)
    if (S.pos && c.accuracy > S.pos.acc * 4 && c.accuracy > 50 && Date.now() - S.pos.at < 10000) return;
    S.geoError = null;
    const prev = S.pos, now = Date.now();
    let speed = c.speed, course = c.heading;
    if ((speed == null || isNaN(speed)) && prev) {   // some phones/browsers omit speed: derive it from the last fix
      const dt = (now - prev.at) / 1000;
      if (dt > 0.5 && dt < 15) {
        const mv = haversine(prev.lat, prev.lon, c.latitude, c.longitude);
        speed = mv.dist < Math.max(3, c.accuracy * 0.5) ? 0 : mv.dist / dt;
        if (prev.speed > 0 && speed > 0) speed = prev.speed * 0.5 + speed * 0.5;
        if (speed > 0 && (course == null || isNaN(course))) course = mv.bearing;
      }
    }
    S.pos = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, alt: c.altitude || 0, altKnown: c.altitude != null, at: now,
              course, speed };
    if (!S.lastSaved || now - S.lastSaved > 20000) {
      S.lastSaved = now;
      try { localStorage.setItem(LS('lastPos'), JSON.stringify([+c.latitude.toFixed(5), +c.longitude.toFixed(5)])); } catch {}
    }
    if (!S.declAt || approx(S.declAt, S.pos) > 5000) {
      try { S.decl = self.magvar.magvar(S.pos.lat, S.pos.lon, (S.pos.alt || 0) / 1000); } catch { S.decl = 0; }
      S.declAt = { lat: S.pos.lat, lon: S.pos.lon };
    }
    recompute();
  }
  function onGeoErr(err) {
    if (err.code === 1) {
      S.geoError = isIOS
        ? 'Location is blocked. Settings → Privacy & Security → Location Services → Safari Websites → “While Using”, then reload.'
        : 'Location is blocked. Tap the lock icon next to the address → Permissions → Location → Allow, then reload.';
    } else if (!S.pos) {
      S.geoError = 'Waiting for a GPS fix… step outside or near a window.';
    }
    render.all();
  }

  // ---------- compass ----------
  function readScreenAngle() {
    const a = (screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle
            : (typeof window.orientation === 'number' ? window.orientation : 0);
    S.screenAngle = a;
  }
  function onOrientation(e) {
    if (e.beta != null && e.gamma != null) S.tilt = { beta: e.beta, gamma: e.gamma, at: performance.now() };
    let h = null, src = null;
    if (typeof e.webkitCompassHeading === 'number' && e.webkitCompassHeading >= 0) {
      h = e.webkitCompassHeading; src = 'ios';
      S.compassAcc = typeof e.webkitCompassAccuracy === 'number' ? e.webkitCompassAccuracy : null;
    } else if (e.alpha != null && (e.type === 'deviceorientationabsolute' || e.absolute === true)) {
      // prefer the dedicated absolute event when the browser sends both
      if (e.type === 'deviceorientation' && S.absAt && performance.now() - S.absAt < 1000) return;
      if (e.type === 'deviceorientationabsolute') S.absAt = performance.now();
      h = 360 - e.alpha; src = 'android';
    } else {
      return;
    }
    // iOS gives an already-tilt-compensated heading for the top of the device;
    // add the screen rotation so the arrow is right in landscape too.
    S.magHeading = norm360(h + S.screenAngle);
    S.headingSrc = src;
    if (!S.headingAt) render.status();
    S.headingAt = performance.now();
  }
  let orientationAttached = false;
  function attachOrientation() {
    if (orientationAttached) return;
    orientationAttached = true;
    readScreenAngle();
    window.addEventListener('deviceorientationabsolute', onOrientation);
    window.addEventListener('deviceorientation', onOrientation);
    if (screen.orientation) screen.orientation.addEventListener?.('change', readScreenAngle);
    window.addEventListener('orientationchange', readScreenAngle);
  }
  const needsMotionPermission = () =>
    typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function';

  // true heading in degrees, or null
  function trueHeading() {
    const fresh = S.headingAt && performance.now() - S.headingAt < 2000;
    if (fresh && S.magHeading != null) return norm360(S.magHeading + S.decl);
    const simH = new URLSearchParams(location.search).get('heading');
    if (simH != null) return norm360(+simH);
    // no compass sensor: fall back to GPS course while moving
    if (S.pos && S.pos.course != null && !isNaN(S.pos.course) && (S.pos.speed || 0) > 1) return S.pos.course;
    return null;
  }

  // ---------- render ----------
  const anim = { dial: 0, arrow: 0, last: 0, labelRot: null, liveAt: 0 };
  const labelEls = [];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const polar = (deg, r) => [r * Math.sin(deg * RAD), -r * Math.cos(deg * RAD)];
  const haptic = (ms) => { if (S.haptics && navigator.vibrate) navigator.vibrate(ms); };

  function frame(t) {
    const dt = Math.min(100, t - (anim.last || t)); anim.last = t;
    const k = 1 - Math.exp(-dt / 70); // frame-rate-independent smoothing
    const h = trueHeading();
    const tgt = S.target;

    anim.dial += shortest((h == null ? 0 : -h) - anim.dial) * k;           // dial / map rotation
    const rel = tgt ? (h == null ? tgt.bearing : tgt.bearing - h) : anim.arrow;
    anim.arrow += shortest(rel - anim.arrow) * k;                           // arrow relative to you

    // facing the target? (hysteresis so it doesn't flicker) → one light haptic
    let aligned = false;
    if (tgt && h != null) {
      const off = Math.abs(shortest(tgt.bearing - h));
      aligned = S.aligned ? off < 7 : off < 4;
    }
    if (aligned !== S.aligned) {
      S.aligned = aligned;
      el.compass.classList.toggle('aligned', aligned);
      el.finder.classList.toggle('aligned', aligned);
      if (aligned) haptic(10);
    }

    if (S.view === 'compass') drawCompass(h, tgt);
    else if (S.view === 'finder') el.fArrow.style.transform = `rotate(${anim.arrow.toFixed(2)}deg)`;
    else if (S.view === 'game') game.frame(t, dt, h);

    if (t - anim.liveAt > 120) { anim.liveAt = t; render.live(); }
    requestAnimationFrame(frame);
  }

  function drawCompass(h, tgt) {
    const rot = anim.dial;
    el.dialRot.setAttribute('transform', `rotate(${rot.toFixed(2)})`);
    // numbers and N/E/S/W orbit with the dial but stay upright
    if (anim.labelRot == null || Math.abs(rot - anim.labelRot) > 0.05) {
      anim.labelRot = rot;
      for (const L of labelEls) {
        const [x, y] = polar(L.deg + rot, L.r);
        L.node.setAttribute('x', x.toFixed(2)); L.node.setAttribute('y', y.toFixed(2));
      }
    }
    el.cArrow.setAttribute('transform', `rotate(${anim.arrow.toFixed(2)})`);
    el.cArrow.style.display = tgt ? '' : 'none';
    el.compass.classList.toggle('nosensor', h == null);
  }

  function buildDial() {
    const NS = 'http://www.w3.org/2000/svg';
    for (let d = 0; d < 360; d += 2) {
      const major = d % 30 === 0;
      const [x1, y1] = polar(d, major ? 144 : 150), [x2, y2] = polar(d, 170);
      const ln = document.createElementNS(NS, 'line');
      ln.setAttribute('x1', x1.toFixed(2)); ln.setAttribute('y1', y1.toFixed(2));
      ln.setAttribute('x2', x2.toFixed(2)); ln.setAttribute('y2', y2.toFixed(2));
      ln.setAttribute('class', 'tick' + (major ? ' major' : ''));
      el.ticks.appendChild(ln);
    }
    const add = (deg, r, cls, text) => {
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('class', cls); t.textContent = text;
      el.labels.appendChild(t);
      labelEls.push({ node: t, deg, r });
    };
    for (let d = 0; d < 360; d += 30) add(d, 188, 'deg', String(d));
    [['N', 0], ['E', 90], ['S', 180], ['W', 270]].forEach(([c, d]) => add(d, 112, 'cardinal', c));
  }

  function dms(v, pos, neg) {
    const total = Math.round(Math.abs(v) * 3600);
    const d = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    return `${d}°${m}′${s}″ ${v >= 0 ? pos : neg}`;
  }
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const setHTML = (node, html) => { if (node.innerHTML !== html) node.innerHTML = html; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const isHere = (t, p) => t && p && t.dist <= Math.max(15, p.acc);

  const render = {
    all() { this.mode(); this.target(); if (nearby.state) this.list(); },
    status() { this.target(); },
    mode() {
      el.body.dataset.mode = S.mode;
      for (const b of document.querySelectorAll('.seg button')) b.setAttribute('aria-selected', String(b.dataset.mode === S.mode));
      el.seg.dataset.pos = String(SEG_ORDER.indexOf(S.mode));
      setText(el.sheetTitle, `Nearby ${MODES[S.mode].plural}`);
    },
    // everything that changes with position / target (≈1×/s)
    target() {
      const t = S.target, p = S.pos, live = S.live[S.mode], label = MODES[S.mode].label;
      el.autoBtn.hidden = !S.pinned && !S.custom;
      el.big.classList.remove('here');
      el.finder.classList.remove('here');

      if (p) {
        setText(el.coords, `${dms(p.lat, 'N', 'S')}  ${dms(p.lon, 'E', 'W')}` +
          (p.altKnown ? `  ·  ${Math.round(p.alt)} m Elevation` : '') + `  ·  ±${Math.round(p.acc)} m`);
      } else {
        setText(el.coords, S.geoError ? '' : 'Locating…');
      }

      let title, sub, dist = null, unit = '';
      if (!p) {
        title = S.geoError ? 'Location Needed' : 'Finding Your Location…';
        sub = S.geoError || '\u00a0';
      } else if (!t) {
        if (S.mode === 'home') {
          title = 'No Home Saved';
          sub = 'Add one in Settings, or long-press the Waypoint map.';
        } else {
          title = live?.loading ? 'Searching Nearby…' : `No ${MODES[S.mode].plural} Found`;
          sub = live?.loading ? '\u00a0' : live?.failAt ? 'Map server busy. Retrying…' : 'Nothing mapped within 80 km.';
        }
      } else {
        title = t.place.name;
        sub = [S.custom ? 'Dropped pin' : S.pinned ? (S.mode === 'home' ? 'Home' : 'Pinned') : `Nearest ${label}`,
               t.place.addr, t.place.hours].filter(Boolean).join('  ·  ');
        [dist, unit] = fmtDist(t.dist);
      }
      const here = isHere(t, p);

      // Compass
      setText(el.name, title);
      if (!t) { setText(el.dirLine, p ? sub : (S.geoError || '\u00a0')); setText(el.addrLine, '\u00a0'); }
      else setText(el.addrLine, sub);
      if (here) { setText(el.distNum, 'You’re Here'); setText(el.distUnit, ''); el.big.classList.add('here'); }
      else { setText(el.distNum, dist ?? '—'); setText(el.distUnit, unit); }

      // Finder
      setText(el.fName, title);
      setText(el.fSub, t ? sub : (p ? '\u00a0' : sub));
      if (here) { setText(el.fDist, 'Here'); el.finder.classList.add('here'); }
      else setHTML(el.fDist, dist ? `${dist}<small>${unit}</small>` : '—');

      // Waypoint
      setText(el.gTag, S.custom ? 'DROPPED PIN' : S.mode === 'home' ? 'HOME' : S.pinned ? 'PINNED' : 'WAYPOINT');
      setText(el.gName, t ? t.place.name : title);
      setText(el.gDist, t ? (here ? 'YOU’RE HERE' : `${dist} ${unit.toUpperCase()}  ·  ${cardinal(t.bearing)}`) : '\u00a0');

      setGo(t ? t.place : null);
      this.hint();
      game.sync();
    },
    // heading-dependent text (≈8×/s)
    live() {
      const t = S.target, p = S.pos;
      if (!t || !p) { setText(el.fDir, '\u00a0'); return; }
      const h = trueHeading();
      let turn = '', fdir;
      if (isHere(t, p)) fdir = 'It’s right around you';
      else if (h == null) fdir = `${Math.round(t.bearing)}° ${cardinal(t.bearing)}`;
      else {
        const d = shortest(t.bearing - h), a = Math.abs(d), side = d > 0 ? 'right' : 'left';
        turn = a < 5 ? 'Straight ahead' : `${Math.round(a)}° to your ${side}`;
        fdir = a < 7 ? 'ahead' : a > 155 ? 'behind you' : `to your ${side}`;
      }
      setHTML(el.dirLine, `<b>${Math.round(t.bearing)}° ${cardinal(t.bearing)}</b>${turn ? `  ·  ${turn}` : ''}`);
      setText(el.fDir, fdir);
    },
    hint() {
      const h = trueHeading();
      let html = '';
      if (S.mode === 'home' && S.pos && !S.target) {
        html = 'No home saved yet. <button type="button" id="addHomeBtn">Add a Home</button>';
      } else if (S.pos && h == null && S.started) {
        html = needsMotionPermission() ? '' : 'No compass on this device. North is up.';
      } else if (h != null && S.compassAcc != null && (S.compassAcc < 0 || S.compassAcc > 25)) {
        html = 'Compass accuracy is low. Move your phone in a figure-8 to calibrate.';
      }
      el.hint.hidden = !html;
      setHTML(el.hint, html);
      const b = document.getElementById('enableCmp');
      if (b) b.onclick = requestMotion;
      const ah = document.getElementById('addHomeBtn');
      if (ah) ah.onclick = () => { homesPage('browse'); settings.set('large'); setTimeout(() => el.homeSearch.focus(), 350); };
    },
    list() {
      const h = trueHeading();
      const shown = S.listMax || 25;
      const items = S.ranked.slice(0, shown);
      if (S.target && !items.some((r) => r.place.id === S.target.place.id)) items.unshift(S.target);
      if (!items.length) { setHTML(el.list, '<li class="empty">Nothing found yet.</li>'); return; }
      el.list.innerHTML = '';
      for (const r of items) {
        const li = document.createElement('li');
        const sel = S.target && r.place.id === S.target.place.id;
        const rot = h == null ? r.bearing : r.bearing - h;
        const [n, u] = fmtDist(r.dist);
        li.innerHTML = `
          <svg class="li-arrow" viewBox="-12 -12 24 24" style="transform:rotate(${rot.toFixed(1)}deg)" aria-hidden="true"><path d="M0 -10 L7 7 L0 3 L-7 7 Z" fill="currentColor"/></svg>
          <div style="min-width:0"><div class="li-name">${esc(r.place.name)}</div><div class="li-meta"></div></div>
          <div class="li-dist">${n} ${u}${sel ? ' <span class="check">✓</span>' : ''}</div>`;
        li.querySelector('.li-meta').textContent =
          [cardinal(r.bearing), r.place.addr, r.place.src === 'mine' ? 'Added by you' : ''].filter(Boolean).join('  ·  ');
        if (r.place.src === 'mine') {
          const del = document.createElement('button');
          del.type = 'button'; del.className = 'li-del'; del.textContent = 'Delete';
          del.onclick = (ev) => { ev.stopPropagation(); removeMine(r.place.id); };
          li.querySelector('.li-meta').after(del);
        }
        li.onclick = () => {
          S.custom = null;
          S.pinned = (S.ranked[0] && S.ranked[0].place.id === r.place.id) ? null : r.place.id;
          nearby.set(null); recompute();
        };
        el.list.appendChild(li);
      }
      const left = S.places[S.mode].size - shown;
      if (left > 0) {
        const li = document.createElement('li');
        li.className = 'more'; li.setAttribute('role', 'button'); li.tabIndex = 0;
        li.textContent = `Show ${Math.min(25, left)} More  ·  ${left} left`;
        li.onclick = () => { S.listMax = shown + 25; recompute(); render.list(); };
        el.list.appendChild(li);
      }
    },
  };

  function setGo(place) {
    if (!place) { el.go.setAttribute('aria-disabled', 'true'); el.go.href = '#'; return; }
    el.go.removeAttribute('aria-disabled');
    el.go.href = mapsLink(place.lat, place.lon, place.name, true);
  }
  function mapsLink(lat, lon, name, directions) {
    const ll = `${lat},${lon}`;
    if (isIOS) return directions ? `https://maps.apple.com/?daddr=${ll}&q=${encodeURIComponent(name)}` : `https://maps.apple.com/?ll=${ll}&q=${encodeURIComponent(name)}`;
    return directions ? `https://www.google.com/maps/dir/?api=1&destination=${ll}` : `https://www.google.com/maps/search/?api=1&query=${ll}`;
  }

  // ---------- sheets: medium / large detents, grabber, swipe to dismiss ----------
  function makeSheet(root, scrim, onOpen, onClose) {
    const top = root.querySelector('.sheet-top'), scroll = root.querySelector('.sheet-scroll');
    const grabber = root.querySelector('.grabber'), closeB = root.querySelector('.close');
    const api = { state: null, set };
    const H = () => root.getBoundingClientRect().height || innerHeight * 0.94;
    const detentY = (s) => (s === 'large' ? 0 : Math.max(0, H() - innerHeight * 0.52));
    function set(state) {
      api.state = state;
      root.classList.remove('dragging');
      if (!state) {
        root.style.transform = '';
        root.classList.remove('open');
        root.setAttribute('aria-hidden', 'true');
        scrim.hidden = true;
        if (root.contains(document.activeElement)) document.activeElement.blur();
        if (onClose) onClose();
        return;
      }
      if (onOpen) onOpen();
      if (!root.classList.contains('open')) api.openedAt = performance.now();
      root.classList.add('open');
      root.setAttribute('aria-hidden', 'false');
      scrim.hidden = false;
      root.style.transform = `translateY(${detentY(state)}px)`;
      // at half height the sheet's lower part is below the screen: pad the list by that much so its end can be scrolled to
      root.style.setProperty('--off', `${Math.round(detentY(state))}px`);
    }
    let y0 = 0, base = 0, last = 0, lastT = 0, vel = 0, active = false;
    const begin = (y) => { active = true; y0 = last = y; lastT = performance.now(); vel = 0; base = detentY(api.state); root.classList.add('dragging'); };
    const move = (y) => {
      if (!active) return;
      const now = performance.now();
      vel = (y - last) / Math.max(1, now - lastT); last = y; lastT = now;
      let ty = base + (y - y0);
      if (ty < 0) ty *= 0.25; // rubber-band past the top
      root.style.transform = `translateY(${ty}px)`;
    };
    const end = (y) => {
      if (!active) return;
      active = false;
      const projected = base + (y - y0) + vel * 200;
      const opts = [['large', detentY('large')], ['medium', detentY('medium')], [null, H()]];
      opts.sort((a, b) => Math.abs(a[1] - projected) - Math.abs(b[1] - projected));
      set(opts[0][0]);
    };
    top.addEventListener('pointerdown', (e) => { if (e.target.closest('.close, .head-btn, .search-bar')) return; top.setPointerCapture(e.pointerId); begin(e.clientY); });
    top.addEventListener('pointermove', (e) => move(e.clientY));
    top.addEventListener('pointerup', (e) => {
      const moved = Math.abs(e.clientY - y0) > 6; end(e.clientY);
      if (!moved && e.target === grabber) set(api.state === 'large' ? 'medium' : 'large');
    });
    top.addEventListener('pointercancel', (e) => end(e.clientY));
    // pulling down from the top of the content also drags the sheet
    let ty0 = null;
    let up0 = null;
    scroll.addEventListener('touchstart', (e) => {
      ty0 = scroll.scrollTop <= 0 && !e.target.closest('.pick') ? e.touches[0].clientY : null;
      up0 = api.state === 'medium' && !e.target.closest('.pick') ? e.touches[0].clientY : null;
    }, { passive: true });
    scroll.addEventListener('touchmove', (e) => {
      // swiping the list up at half height opens the sheet fully first (like Apple Maps)
      if (up0 != null && up0 - e.touches[0].clientY > 12) { up0 = null; ty0 = null; e.preventDefault(); set('large'); return; }
      if (ty0 == null) return;
      const y = e.touches[0].clientY;
      if (!active && y - ty0 > 8) begin(ty0);
      if (active) { e.preventDefault(); move(y); }
    }, { passive: false });
    scroll.addEventListener('touchend', (e) => { if (active) end(e.changedTouches[0].clientY); ty0 = null; });
    closeB.addEventListener('click', () => set(null));
    // ignore the tap that ends the gesture which opened the sheet (e.g. a long-press)
    scrim.addEventListener('click', () => { if (performance.now() - (api.openedAt || 0) > 500) set(null); });
    return api;
  }
  const nearby = makeSheet(el.sheet, el.backdrop, () => render.list());
  const settings = makeSheet(el.settingsSheet, el.settingsScrim, () => renderHomes(), () => homesPage('browse'));
  const pinSheet = makeSheet(el.pinSheet, el.pinScrim, null, () => game.clearPin());

  // ---------- views ----------
  const VIEWS = ['compass', 'finder', 'game'];
  function setView(v, temporary) {
    if (!VIEWS.includes(v)) v = 'compass';
    S.view = v;
    if (!temporary) localStorage.setItem(LS('view'), v);
    el.body.dataset.view = v;
    for (const li of el.viewList.children) li.setAttribute('aria-checked', String(li.dataset.view === v));
    document.querySelector('meta[name="theme-color"]').content = v === 'game' ? '#141a21' : '#000000';
    if (v === 'game') game.show();
    render.all();
  }

  // ---------- Waypoint: game-style map (MapLibre + OpenFreeMap vector tiles) ----------
  const PINK = '#ff2d95';
  const MODE_COLOR = { liquor: '#ff9230', club: '#db34f2', bar: '#00d2e0', home: '#6d7cff' };
  const lerp = (a, b, e) => a + (b - a) * e;
  const easeOut = (x) => 1 - Math.pow(1 - x, 3);
  const travelProfile = (t) => (S.travel !== 'auto' ? S.travel : (t && t.dist < 1500 ? 'foot' : 'car'));

  // ---------- offline map: tiles & fonts kept on the device ----------
  // MapLibre asks for tiles through the ofm:// protocol, so they go through here (main thread, no service-worker
  // quirks): cache first, network to fill gaps, quiet refresh after two weeks. "Save Map Offline" fills a second
  // cache that is never trimmed.
  const TILES = (() => {
    // 'data-tiles' (v1) could hold empty tiles: the buffer was handed to MapLibre before it was copied into the cache
    const RUNTIME = 'data-tiles-v2', SAVED = 'data-tiles-saved', MAX = 4000, FRESH = 14 * 864e5;
    try { caches.delete('data-tiles'); } catch {}
    const tileKey = (z, x, y) => `${location.origin}/__tiles/${z}/${x}/${y}.pbf`;
    const fontKey = (f, r) => `${location.origin}/__fonts/${encodeURIComponent(f)}/${r}.pbf`;
    const fontURL = (f, r) => `https://tiles.openfreemap.org/fonts/${encodeURIComponent(f)}/${r}.pbf`;
    const resp = (buf) => new Response(buf, { headers: { 'content-type': 'application/x-protobuf', 'x-at': String(Date.now()) } });
    let template = null, tplPromise = null, puts = 0, registered = false;

    function getTemplate() {
      if (template) return Promise.resolve(template);
      if (!tplPromise) tplPromise = (async () => {
        const stored = localStorage.getItem(LS('tileTpl'));
        if (!navigator.onLine && stored) return (template = stored);
        const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 5000);
        try {
          const j = await (await fetch('https://tiles.openfreemap.org/planet', { signal: ctl.signal })).json();
          template = j.tiles[0]; localStorage.setItem(LS('tileTpl'), template);
        } catch { template = stored; }
        finally { clearTimeout(timer); tplPromise = null; }
        if (!template) throw new Error('no tile source');
        return template;
      })();
      return tplPromise;
    }
    async function net(z, x, y, signal) {
      const res = await fetch((await getTemplate()).replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal });
      if (!res.ok) throw new Error('tile ' + res.status);
      return res.arrayBuffer();
    }
    async function lookup(key) {
      try {
        return (await (await caches.open(RUNTIME)).match(key)) || (await (await caches.open(SAVED)).match(key)) || null;
      } catch { return null; }
    }
    // MapLibre takes ownership of the buffers it's given (they become empty), so cache a copy taken right away
    function store(key, buf) {
      const copy = buf.slice(0);
      if (!copy.byteLength) return;
      storeCopy(key, copy);
    }
    async function storeCopy(key, buf) {
      try {
        const c = await caches.open(RUNTIME);
        await c.put(key, resp(buf));
        if (++puts % 100 === 0) {
          const keys = await c.keys();
          for (const k of keys.slice(0, Math.max(0, keys.length - MAX))) await c.delete(k);
        }
      } catch {}
    }
    async function tile(z, x, y, signal) {
      const key = tileKey(z, x, y);
      const hit = await lookup(key);
      if (hit) {
        const buf = await hit.arrayBuffer();
        if (buf.byteLength) {
          if (navigator.onLine && Date.now() - (+hit.headers.get('x-at') || 0) > FRESH) net(z, x, y).then((b) => store(key, b)).catch(() => {});
          return buf;
        }
      }
      for (let attempt = 0; ; attempt++) {
        try {
          const buf = await net(z, x, y, signal);
          store(key, buf);
          return buf;
        } catch (e) {
          if ((signal && signal.aborted) || attempt >= 2 || !navigator.onLine) throw e;
          await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
        }
      }
    }
    async function font(f, r, signal) {
      const key = fontKey(f, r);
      const hit = await lookup(key);
      if (hit) { const b = await hit.arrayBuffer(); if (b.byteLength) return b; }
      const res = await fetch(fontURL(f, r), { signal });
      if (!res.ok) throw new Error('font ' + res.status);
      const buf = await res.arrayBuffer();
      try { await (await caches.open(SAVED)).put(key, resp(buf.slice(0))); } catch {}
      return buf;
    }
    function register() {
      if (registered) return;
      registered = true;
      maplibregl.addProtocol('ofm', async (params, ctl) => {
        const [z, x, y] = params.url.slice('ofm://'.length).split('/').map(Number);
        return { data: await tile(z, x, y, ctl && ctl.signal) };
      });
      maplibregl.addProtocol('ofmfont', async (params, ctl) => {
        const [f, r] = decodeURIComponent(params.url.slice('ofmfont://'.length)).split('/');
        return { data: await font(f, r, ctl && ctl.signal) };
      });
    }
    const xy = (lat, lon, z) => {
      const n = 2 ** z;
      return [Math.floor((lon + 180) / 360 * n), Math.floor((1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2 * n)];
    };
    // every tile (zoom 5–14; the map over-zooms beyond 14) within `km` of a point, plus the label fonts
    async function download(lat, lon, km, progress) {
      await getTemplate();
      const dLat = km / 110.54, dLon = km / (111.32 * Math.cos(lat * RAD));
      const jobs = [];
      const saved = await caches.open(SAVED);
      for (let z = 5; z <= 14; z++) {
        const [x0, y0] = xy(lat + dLat, lon - dLon, z), [x1, y1] = xy(lat - dLat, lon + dLon, z);
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
          jobs.push(async () => {
            const key = tileKey(z, x, y);
            if (await saved.match(key)) return;
            await saved.put(key, resp(await net(z, x, y)));
          });
        }
      }
      for (const [f, r] of [['Noto Sans Bold', '0-255'], ['Noto Sans Bold', '256-511'], ['Noto Sans Bold', '1536-1791'],
                            ['Noto Sans Italic', '0-255'], ['Noto Sans Italic', '1536-1791']]) {
        jobs.push(() => font(f, r).catch(() => {}));
      }
      let next = 0, done = 0, failed = 0;
      const worker = async () => {
        while (next < jobs.length) {
          const job = jobs[next++];
          try { await job(); } catch { failed++; }
          done++;
          if (done % 8 === 0 || done === jobs.length) progress(done, jobs.length);
        }
      };
      await Promise.all(Array.from({ length: 6 }, worker));
      return { total: jobs.length, failed };
    }
    return { register, download, getTemplate };
  })();

  // ---------- voice guidance ----------
  const voice = {
    on: localStorage.getItem(LS('voice')) !== '0',
    unlocked: false,
    pick() {
      if (this.v !== undefined) return this.v;
      const vs = ('speechSynthesis' in window && speechSynthesis.getVoices()) || [];
      if (!vs.length) return null;
      this.v = vs.find((v) => /^en[-_](GB|US|AU)/i.test(v.lang) && v.localService) || vs.find((v) => /^en/i.test(v.lang)) || null;
      return this.v;
    },
    say(text) {
      if (!this.on || !text || !('speechSynthesis' in window)) return;
      try {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        const v = this.pick();
        if (v) u.voice = v;
        u.lang = (v && v.lang) || 'en-GB';
        u.rate = 1.03;
        speechSynthesis.speak(u);
      } catch {}
    },
    // iOS only lets a page speak after it has spoken once from a tap
    unlock() {
      if (this.unlocked || !('speechSynthesis' in window)) return;
      this.unlocked = true;
      try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch {}
    },
    set(on) {
      this.on = on;
      localStorage.setItem(LS('voice'), on ? '1' : '0');
      el.gVoice.setAttribute('aria-pressed', String(on));
      if (!on && 'speechSynthesis' in window) speechSynthesis.cancel();
    },
  };

  const game = (() => {
    let map = null, ready = false, libPromise = null, creating = null, player = null, pinMarker = null;
    const G = {
      lat: null, lon: null, zoom: 16, follow: true, blend: null,
      route: null, cum: null, durCum: null, steps: [], routeKey: null, routeLen: 0, routeDur: 0, routeAt: 0, fetching: false,
      failKey: null, routeId: 0, spoken: new Set(), nav: null, nextTurnIn: null, tickAt: 0, arrivedFor: null,
      lastPulse: 0, placesKey: '', progress: null,
      src: 'osrm', routeWall: 0, traffic: [], limits: [], limit: null,
    };
    const freshNav = () => ({ fixAt: 0, fixPerf: 0, alongFix: 0, along: null, idx: 0, onRoute: null, offSince: null, wrongSince: null, wrongWay: false, speed: 0, hdg: G.nav ? G.nav.hdg : null });
    G.nav = freshNav();

    const roadW = (scale) => ['interpolate', ['exponential', 1.5], ['zoom'],
      12, ['*', scale, ['match', ['get', 'class'], ['motorway', 'trunk'], 2.2, ['primary', 'secondary'], 1.5, ['tertiary', 'minor'], 0.9, 0.5]],
      18, ['*', scale, ['match', ['get', 'class'], ['motorway', 'trunk'], 30, ['primary', 'secondary'], 24, ['tertiary', 'minor'], 15, 9]]];
    const ROADS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'];
    const NAME = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
    const STYLE = {
      version: 8,
      glyphs: 'ofmfont://{fontstack}/{range}',
      sources: { omt: { type: 'vector', tiles: ['ofm://{z}/{x}/{y}'], minzoom: 0, maxzoom: 14 } },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#1b222b' } },
        { id: 'landcover', type: 'fill', source: 'omt', 'source-layer': 'landcover', paint: { 'fill-color': '#1d2a25', 'fill-opacity': 0.55 } },
        { id: 'landuse', type: 'fill', source: 'omt', 'source-layer': 'landuse', paint: { 'fill-color': '#202832', 'fill-opacity': 0.5 } },
        { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': '#1f3529', 'fill-opacity': 0.85 } },
        { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#0d2b42' } },
        { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', paint: { 'line-color': '#0d2b42', 'line-width': 2 } },
        { id: 'aeroway', type: 'fill', source: 'omt', 'source-layer': 'aeroway', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#252d37' } },
        { id: 'paths', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 14,
          filter: ['match', ['get', 'class'], ['path', 'track'], true, false],
          paint: { 'line-color': '#3b4552', 'line-width': 1.2, 'line-dasharray': [2, 2] } },
        { id: 'road-casing', type: 'line', source: 'omt', 'source-layer': 'transportation',
          filter: ['match', ['get', 'class'], ROADS, true, false],
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#0c1015', 'line-width': roadW(1.35) } },
        { id: 'road', type: 'line', source: 'omt', 'source-layer': 'transportation',
          filter: ['match', ['get', 'class'], ROADS, true, false],
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': ['match', ['get', 'class'], ['motorway', 'trunk'], '#a3afbd', ['primary', 'secondary'], '#86909d', '#646e7a'], 'line-width': roadW(1) } },
        { id: 'buildings', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: 14,
          paint: {
            'fill-extrusion-color': '#2b3440',
            'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8],
            'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
            'fill-extrusion-opacity': 0.9,
          } },
        { id: 'buildings-flat', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 13, layout: { visibility: 'none' },
          paint: { 'fill-color': '#262e39', 'fill-outline-color': '#323c48' } },
        { id: 'road-label', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 14,
          layout: {
            'symbol-placement': 'line', 'text-field': NAME, 'text-font': ['Noto Sans Bold'],
            'text-size': ['interpolate', ['linear'], ['zoom'], 14, 9.5, 18, 13], 'text-transform': 'uppercase',
            'text-letter-spacing': 0.08, 'text-max-angle': 30, 'text-padding': 4,
          },
          paint: { 'text-color': '#c3ccd6', 'text-halo-color': '#0c1015', 'text-halo-width': 1.6 } },
        { id: 'place-label', type: 'symbol', source: 'omt', 'source-layer': 'place',
          filter: ['match', ['get', 'class'], ['city', 'town', 'village', 'suburb', 'quarter', 'neighbourhood'], true, false],
          layout: {
            'text-field': NAME, 'text-font': ['Noto Sans Bold'], 'text-transform': 'uppercase', 'text-letter-spacing': 0.16,
            'text-size': ['match', ['get', 'class'], ['city', 'town'], 16, 12.5], 'text-max-width': 8,
          },
          paint: { 'text-color': '#e7ecf1', 'text-halo-color': 'rgba(10, 12, 16, .9)', 'text-halo-width': 2, 'text-opacity': 0.8 } },
      ],
    };

    function loadLib() {
      if (window.maplibregl) return Promise.resolve();
      if (!libPromise) {
        libPromise = new Promise((res, rej) => {
          const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'vendor/maplibre/maplibre-gl.css';
          document.head.appendChild(css);
          const s = document.createElement('script'); s.src = 'vendor/maplibre/maplibre-gl.js';
          s.onload = res; s.onerror = () => { libPromise = null; rej(new Error('maplibre failed to load')); };
          document.head.appendChild(s);
        });
      }
      return libPromise;
    }

    const line = (coords) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } });
    const pointFC = (pl) => ({ type: 'FeatureCollection', features: pl ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [pl.lon, pl.lat] } }] : [] });

    async function create() {
      await loadLib();
      TILES.register();
      let last = null;
      try { last = JSON.parse(localStorage.getItem(LS('lastPos')) || 'null'); } catch {}
      const p = S.pos || (last && { lat: last[0], lon: last[1] }) || { lat: 25.2048, lon: 55.2708 };
      G.placeholder = !S.pos;
      G.lat = p.lat; G.lon = p.lon;
      map = new maplibregl.Map({
        container: el.gMap, style: STYLE, center: [p.lon, p.lat], zoom: 16, pitch: 52, bearing: 0,
        attributionControl: false, fadeDuration: 0, maxPitch: 65, dragRotate: true, touchPitch: true,
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
      });
      map.on('error', (e) => console.warn('map', e && e.error && e.error.message));
      await new Promise((res) => map.once('load', res));

      // places of the current type (tap to go there)
      map.addSource('places', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'places-dot', type: 'circle', source: 'places',
        paint: { 'circle-color': ['get', 'color'], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 4, 17, 8],
                 'circle-stroke-color': '#0b0f14', 'circle-stroke-width': 2, 'circle-pitch-alignment': 'map' } });
      map.addLayer({ id: 'places-label', type: 'symbol', source: 'places', minzoom: 14.5,
        layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Italic'], 'text-size': 11.5, 'text-offset': [0, 1.1],
                  'text-anchor': 'top', 'text-max-width': 9, 'text-optional': true },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#0b0f14', 'text-halo-width': 1.6 } });

      // route
      map.addSource('route', { type: 'geojson', data: line([]) });
      const w = (a, b) => ['interpolate', ['linear'], ['zoom'], 12, a, 18, b];
      map.addLayer({ id: 'route-glow', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': PINK, 'line-width': w(10, 30), 'line-opacity': 0.35, 'line-blur': 8 } });
      map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#3d0420', 'line-width': w(6, 17) } });
      map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': PINK, 'line-width': w(3.5, 11) } });
      // traffic on your route (TomTom): amber slow, orange/red queues, dark red closed
      map.addSource('traffic', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'route-traffic', type: 'line', source: 'traffic', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['match', ['get', 'mag'], 1, '#ffb020', 2, '#ff7a1a', 3, '#ff2d2d', 4, '#9b0d0d', '#ffb020'], 'line-width': w(3.5, 11) } });

      // waypoint
      map.addSource('target', { type: 'geojson', data: pointFC(null) });
      map.addLayer({ id: 'target-pulse', type: 'circle', source: 'target',
        paint: { 'circle-color': PINK, 'circle-opacity': 0.3, 'circle-radius': 22, 'circle-pitch-alignment': 'map', 'circle-blur': 0.3 } });
      map.addLayer({ id: 'target-dot', type: 'circle', source: 'target',
        paint: { 'circle-color': PINK, 'circle-radius': 10, 'circle-stroke-color': '#fff', 'circle-stroke-width': 3, 'circle-pitch-alignment': 'map' } });

      // you: flat game-style arrow lying on the map + orbiting waypoint chevron
      const me = document.createElement('div');
      me.className = 'g-me';
      me.innerHTML = '<svg class="g-orbit" viewBox="-60 -60 120 120"><path d="M0 -52 L9 -38 L0 -42 L-9 -38 Z"/></svg>' +
                     '<svg class="g-player" viewBox="-30 -30 60 60"><path d="M0 -19 L13 15 L0 8 L-13 15 Z"/></svg>';
      G.orbit = me.firstElementChild;
      player = new maplibregl.Marker({ element: me, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([p.lon, p.lat]).addTo(map);

      // gestures → stop following until Re-center. The follow camera moves the map every frame, which would
      // cancel a gesture as it starts, so pause it as soon as a finger lands and leave follow once it moves.
      const exitFollow = () => { if (G.follow) { G.follow = false; G.blend = null; el.gRecenter.hidden = false; obstAt = 0; if (G.mini) miniStack(); } };
      ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart'].forEach((ev) => map.on(ev, (e) => { if (e.originalEvent) exitFollow(); }));
      const cc = map.getCanvasContainer();
      let t0 = null;
      const opt = { passive: true, capture: true };
      cc.addEventListener('touchstart', (e) => {
        G.touching = true;
        t0 = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        if (e.touches.length > 1) exitFollow();
      }, opt);
      cc.addEventListener('touchmove', (e) => {
        if (t0 && (e.touches.length > 1 || Math.hypot(e.touches[0].clientX - t0.x, e.touches[0].clientY - t0.y) > 8)) exitFollow();
      }, opt);
      const endTouch = (e) => { if (!e.touches || !e.touches.length) { G.touching = false; t0 = null; G.resumeAt = performance.now() + 350; } };
      cc.addEventListener('touchend', endTouch, opt);
      cc.addEventListener('touchcancel', endTouch, opt);
      cc.addEventListener('mousedown', (e) => { G.touching = true; t0 = { x: e.clientX, y: e.clientY }; }, true);
      window.addEventListener('mousemove', (e) => { if (G.touching && t0 && Math.hypot(e.clientX - t0.x, e.clientY - t0.y) > 8) exitFollow(); });
      window.addEventListener('mouseup', () => { if (G.touching) { G.touching = false; t0 = null; G.resumeAt = performance.now() + 350; } });
      cc.addEventListener('wheel', exitFollow, opt);

      // tap a place → go there
      map.on('click', 'places-dot', (e) => {
        const id = e.features && e.features[0] && e.features[0].properties.id;
        if (!id) return;
        S.custom = null; S.pinned = id; haptic(10); recompute();
      });
      map.on('mouseenter', 'places-dot', () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', 'places-dot', () => { map.getCanvas().style.cursor = ''; });

      // long-press (or right-click) → dropped pin
      let lp = null;
      const cancelLP = () => { if (lp) { clearTimeout(lp.timer); lp = null; } };
      map.on('touchstart', (e) => {
        cancelLP();
        if (!e.originalEvent.touches || e.originalEvent.touches.length !== 1) return;
        const pt = e.point;
        lp = { pt, timer: setTimeout(() => { lp = null; haptic(15); openPin(map.unproject(pt)); }, 550) };
      });
      map.on('touchmove', (e) => { if (lp && Math.hypot(e.point.x - lp.pt.x, e.point.y - lp.pt.y) > 10) cancelLP(); });
      map.on('touchend', cancelLP);
      map.on('touchcancel', cancelLP);
      map.on('contextmenu', (e) => openPin(e.lngLat));

      ready = true;
      applyMini();
      sync();
    }

    // landscape minimap: flat, label-free map; portrait: the full 3D map
    function applyMini() {
      if (!ready) return;
      const vis = (id, on) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
      vis('buildings', !G.mini); vis('buildings-flat', G.mini);
      vis('road-label', !G.mini); vis('place-label', !G.mini); vis('places-label', !G.mini);
      G.blend = null;
      map.resize();
    }
    function setMini(on) {
      if (G.mini === on) return;
      G.mini = on;
      obstAt = 0;
      if (!on) for (const n of [el.gRecenter, el.mmSpeed, el.mmLimit]) n.style.bottom = '';   // portrait layout from CSS again
      applyMini();
    }

    function show() {
      if (!creating) creating = create().catch((e) => { creating = null; setText(el.gStatus, 'MAP FAILED TO LOAD · CHECK CONNECTION'); console.warn(e); });
      requestAnimationFrame(() => { if (map) map.resize(); });
      sync();
    }

    function recenter() {
      if (!map) return;
      const c = map.getCenter();
      G.blend = { t0: performance.now(), from: { lon: c.lng, lat: c.lat, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch(), top: map.getPadding().top || 0 } };
      G.follow = true;
      el.gRecenter.hidden = true;
      obstAt = 0;
      if (G.mini) miniStack();
    }

    // ----- dropped pin -----
    function openPin(ll) {
      if (pinMarker) pinMarker.remove();
      const elPin = document.createElement('div');
      elPin.innerHTML = '<svg class="g-pin" viewBox="-17 -40 34 44"><path d="M0 2 C-4 -10 -14 -16 -14 -26 A14 14 0 1 1 14 -26 C14 -16 4 -10 0 2 Z"/><circle cx="0" cy="-26" r="5" fill="#fff"/></svg>';
      pinMarker = new maplibregl.Marker({ element: elPin, anchor: 'bottom' }).setLngLat(ll).addTo(map);
      S.pin = { lat: +ll.lat.toFixed(6), lon: +ll.lng.toFixed(6) };
      openPinSheet();
    }
    function clearPin() { if (pinMarker) { pinMarker.remove(); pinMarker = null; } }

    // ----- route geometry helpers -----
    function nearestOnRoute(p, coords, from = 0, to = coords.length - 1, course = null) {
      const kx = 111320 * Math.cos(p.lat * RAD), ky = 110540;
      let best = Infinity, idx = from, bu = 0;
      for (let i = from; i < to; i++) {
        if (course != null && Math.abs(shortest(flatBearing(coords[i], coords[i + 1]) - course)) > 90) continue;
        const ax = (coords[i][0] - p.lon) * kx, ay = (coords[i][1] - p.lat) * ky;
        const bx = (coords[i + 1][0] - p.lon) * kx, by = (coords[i + 1][1] - p.lat) * ky;
        const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
        const u = L ? clamp(-(ax * dx + ay * dy) / L, 0, 1) : 0;
        const d = Math.hypot(ax + u * dx, ay + u * dy);
        if (d < best) { best = d; idx = i; bu = u; }
      }
      return { dist: best, idx, u: bu };
    }
    function cumulative(coords) {
      const cum = [0];
      for (let i = 1; i < coords.length; i++) {
        const a = coords[i - 1], b = coords[i];
        const kx = 111320 * Math.cos(a[1] * RAD);
        cum.push(cum[i - 1] + Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * 110540));
      }
      return cum;
    }

    const alongOf = (m) => G.cum[m.idx] + m.u * (G.cum[m.idx + 1] - G.cum[m.idx]);
    // point on the route `d` metres from its start → [lon, lat, segment index]
    function pointAt(d) {
      const c = G.cum, R = G.route;
      d = clamp(d, 0, c[c.length - 1]);
      let lo = 0, hi = c.length - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (c[mid] <= d) lo = mid; else hi = mid; }
      const u = (d - c[lo]) / ((c[hi] - c[lo]) || 1);
      return [R[lo][0] + (R[hi][0] - R[lo][0]) * u, R[lo][1] + (R[hi][1] - R[lo][1]) * u, lo];
    }
    const flatBearing = (a, b) => norm360(Math.atan2((b[0] - a[0]) * Math.cos(a[1] * RAD), b[1] - a[1]) * DEG);
    function bearingAt(d) { // direction of travel, looking a little ahead so it doesn't twitch at vertices
      const total = G.cum[G.cum.length - 1];
      const a = pointAt(Math.min(d, total - 1) - 4), b = pointAt(Math.min(d + 22, total));
      return (a[0] === b[0] && a[1] === b[1]) ? flatBearing(pointAt(d - 30), pointAt(d)) : flatBearing(a, b);
    }
    const routeKeyFor = (t) => (t ? `${t.place.id}|${travelProfile(t)}` : null);
    const haveRouteNow = () => !!(S.target && G.route && G.routeKey === routeKeyFor(S.target));
    // steps worth announcing (OSRM also emits "new name" steps when a road just changes its name)
    const isManeuver = (s) => !(s.type === 'depart' || s.type === 'notification' ||
      ((s.type === 'new name' || s.type === 'continue') && (!s.modifier || s.modifier === 'straight')));

    const MOD_ANGLE = { straight: 0, 'slight right': 45, right: 90, 'sharp right': 135, uturn: 180, 'sharp left': -135, left: -90, 'slight left': -45 };
    function instruction(s) {
      const road = english(s.name) || s.ref || '';
      const onto = road ? ` onto \u2068${road}\u2069` : '';  // isolate Arabic names from the English text
      const m = s.modifier || 'straight';
      if (m === 'uturn' && !/roundabout|rotary|arrive/.test(s.type)) return 'Make a U-turn';
      switch (s.type) {
        case 'arrive': return 'Arrive at destination';
        case 'roundabout': case 'rotary': case 'exit roundabout': case 'exit rotary':
          return s.exit ? `Roundabout: exit ${s.exit}${onto}` : `Take the roundabout${onto}`;
        case 'roundabout turn': return `At the roundabout, turn ${m}${onto}`;
        case 'merge': return `Merge${onto}`;
        case 'on ramp': return `Take the ramp${onto}`;
        case 'off ramp': return `Take the exit${onto}`;
        case 'fork': return `Keep ${m.includes('left') ? 'left' : 'right'}${onto}`;
        case 'continue': case 'new name': return m === 'straight' ? `Continue${onto}` : `Keep ${m}${onto}`;
        default:
          if (m === 'uturn') return 'Make a U-turn';
          if (m === 'straight') return `Continue straight${onto}`;
          return `Turn ${m}${onto}`;
      }
    }
    const latin = (x) => (x && !/[\u0590-\u08ff]/.test(x) ? x : '');
    let EN;
    try { EN = new Map(JSON.parse(localStorage.getItem(LS('roadNames')) || '[]')); } catch { EN = new Map(); }
    let enAt = 0, enSaved = EN.size;
    function english(name) {
      if (!name || latin(name)) return name || '';
      if (EN.has(name)) return EN.get(name);
      const now = performance.now();
      if (ready && now - enAt > 1500) {   // learn Arabic → English pairs from the road labels already loaded
        enAt = now;
        for (const f of map.querySourceFeatures('omt', { sourceLayer: 'transportation_name' })) {
          const pr = f.properties || {}, en = pr['name:en'] || pr.name_en || pr['name:latin'];
          if (pr.name && en && latin(en) && !EN.has(pr.name)) EN.set(pr.name, en);
        }
        if (EN.size > enSaved) {   // remember them, so names stay English offline
          enSaved = EN.size;
          try { localStorage.setItem(LS('roadNames'), JSON.stringify([...EN].slice(-3000))); } catch {}
        }
        if (EN.has(name)) return EN.get(name);
      }
      return name;
    }
    const ORD = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];
    const sideOf = (m) => ((m || '').includes('left') ? 'left' : 'right');
    function signOf(s) { // "E11 (North): Sheikh Zayed Road, Al Sharjah" → { refs: "E11 North", to: "Sheikh Zayed Road, Al Sharjah" }
      if (!s.dest) return null;
      const i = s.dest.indexOf(':');
      return i < 0 ? { refs: '', to: s.dest } : { refs: s.dest.slice(0, i).replace(/[()]/g, ''), to: s.dest.slice(i + 1).trim() };
    }
    function speech(s) {
      const road = latin(english(s.name)) || (s.ref || '').split(';')[0].replace(/([A-Z]+)(\d+)/g, '$1 $2');
      const onto = road ? ` onto ${road}` : '';
      const sg = signOf(s), to = sg && latin(sg.to) ? latin(sg.to).split(',')[0] : '';
      const toward = to ? ` toward ${to}` : onto;
      const m = s.modifier || 'straight';
      if (m === 'uturn' && !/roundabout|rotary|arrive/.test(s.type)) return 'Make a U-turn';
      switch (s.type) {
        case 'arrive': return 'You have arrived';
        case 'roundabout': case 'rotary': case 'exit roundabout': case 'exit rotary':
          return s.exit ? `At the roundabout, take the ${ORD[s.exit] || 'exit number ' + s.exit} exit${onto}` : `Enter the roundabout${onto}`;
        case 'roundabout turn': return `At the roundabout, turn ${m}${onto}`;
        case 'merge': return `Merge${onto}`;
        case 'on ramp': return `Take the ramp on the ${sideOf(m)}${toward}`;
        case 'off ramp': return `Take the exit on the ${sideOf(m)}${toward}`;
        case 'fork': return `Keep ${sideOf(m)}${toward}`;
        case 'continue': case 'new name': return m === 'straight' ? `Continue${onto}` : `Keep ${sideOf(m)}${onto}`;
        default:
          if (m === 'uturn') return 'Make a U-turn';
          if (m === 'straight') return `Continue straight${onto}`;
          return `Turn ${m}${onto}`;
      }
    }
    const spokenDist = (m) => {
      if (m >= 950) { const k = String(Math.round(m / 100) / 10); return `${k} ${k === '1' ? 'kilometre' : 'kilometres'}`; }
      return `${m >= 100 ? Math.round(m / 50) * 50 : Math.max(10, Math.round(m / 10) * 10)} metres`;
    };

    function turnIcon(s) {
      if (s.type === 'arrive') return '<circle class="dot" cx="0" cy="0" r="9"/>';
      if (/roundabout|rotary/.test(s.type)) return '<circle cx="0" cy="2" r="8"/><path d="M0 18 V10 M8 -6 L14 -14 M14 -14 L5 -14 M14 -14 L14 -5"/>';
      const a = MOD_ANGLE[s.modifier || 'straight'] ?? 0;
      if (a === 180) return '<path d="M-7 16 V-4 A7 7 0 0 1 7 -4 V8 M1 2 L7 9 L13 2"/>';
      // stem from below, then bend toward the turn direction
      const r = a * RAD, ex = Math.sin(r) * 14, ey = -Math.cos(r) * 14 - 2;
      const hx1 = ex - Math.sin(r - 0.6) * 9, hy1 = ey + Math.cos(r - 0.6) * 9;
      const hx2 = ex - Math.sin(r + 0.6) * 9, hy2 = ey + Math.cos(r + 0.6) * 9;
      return `<path d="M0 16 V-2 L${ex.toFixed(1)} ${ey.toFixed(1)} M${hx1.toFixed(1)} ${hy1.toFixed(1)} L${ex.toFixed(1)} ${ey.toFixed(1)} L${hx2.toFixed(1)} ${hy2.toFixed(1)}"/>`;
    }

    function processRoute(r) {
      const coords = r.geometry.coordinates, cum = cumulative(coords), leg = r.legs[0] || {};
      const durs = leg.annotation && leg.annotation.duration;
      let durCum = null;
      if (durs && durs.length === coords.length - 1) { durCum = [0]; for (const d of durs) durCum.push(durCum[durCum.length - 1] + d); }
      const steps = [];
      let from = 0;
      for (const st of leg.steps || []) {   // map each manoeuvre to its position along the line
        const loc = st.maneuver.location;
        let bi = from, bd = Infinity;
        for (let i = from; i < coords.length; i++) {
          const d = Math.abs(coords[i][0] - loc[0]) + Math.abs(coords[i][1] - loc[1]);
          if (d < bd) { bd = d; bi = i; }
          if (d < 1e-7) break;
        }
        from = bi;
        const ix = st.intersections && st.intersections[0];
        steps.push({ loc: [+loc[0].toFixed(4), +loc[1].toFixed(4)], type: st.maneuver.type, modifier: st.maneuver.modifier, exit: st.maneuver.exit, name: st.name, ref: st.ref,
                     dest: st.destinations || '', exits: st.exits || '', lanes: (ix && ix.lanes) || null, at: cum[bi] });
      }
      const R = { coords, cum, durCum, steps, len: r.distance, dur: r.duration, src: 'osrm', at: Date.now(), delay: 0, traffic: [], limits: [] };
      const x = r.extra;
      if (x) {
        const at = (i) => cum[clamp(i, 0, cum.length - 1)];
        R.src = x.src; R.delay = x.delay || 0;
        R.traffic = x.traffic.map((t) => ({ a: at(t.s), b: at(t.e), mag: t.mag, cat: t.cat, kmh: t.kmh, delay: t.delay, id: t.id || `${t.s}` }));
        R.limits = x.limits.map((l) => ({ a: at(l.s), b: at(l.e), kmh: l.kmh }));
      }
      return R;
    }

    // ----- TomTom (traffic) → the same shape as an OSRM route, so everything downstream stays the same -----
    const TT_MAN = {
      DEPART: ['depart'], ARRIVE: ['arrive', 'straight'], ARRIVE_LEFT: ['arrive', 'left'], ARRIVE_RIGHT: ['arrive', 'right'],
      STRAIGHT: ['turn', 'straight'], KEEP_RIGHT: ['fork', 'slight right'], KEEP_LEFT: ['fork', 'slight left'],
      BEAR_RIGHT: ['turn', 'slight right'], BEAR_LEFT: ['turn', 'slight left'], TURN_RIGHT: ['turn', 'right'], TURN_LEFT: ['turn', 'left'],
      SHARP_RIGHT: ['turn', 'sharp right'], SHARP_LEFT: ['turn', 'sharp left'], MAKE_UTURN: ['turn', 'uturn'], TRY_MAKE_UTURN: ['turn', 'uturn'],
      ENTER_MOTORWAY: ['merge'], ENTER_FREEWAY: ['merge'], ENTER_HIGHWAY: ['merge'], ENTRANCE_RAMP: ['on ramp'],
      TAKE_EXIT: ['off ramp'], MOTORWAY_EXIT_LEFT: ['off ramp', 'slight left'], MOTORWAY_EXIT_RIGHT: ['off ramp', 'slight right'],
      SWITCH_PARALLEL_ROAD: ['fork'], SWITCH_MAIN_ROAD: ['fork'], FOLLOW: ['new name', 'straight'],
      ROUNDABOUT_CROSS: ['roundabout', 'straight'], ROUNDABOUT_RIGHT: ['roundabout', 'right'], ROUNDABOUT_LEFT: ['roundabout', 'left'], ROUNDABOUT_BACK: ['roundabout', 'uturn'],
    };
    const LANE_DIR = { STRAIGHT: 'straight', SLIGHT_RIGHT: 'slight right', RIGHT: 'right', SHARP_RIGHT: 'sharp right', SLIGHT_LEFT: 'slight left',
                       LEFT: 'left', SHARP_LEFT: 'sharp left', U_TURN_LEFT: 'uturn', U_TURN_RIGHT: 'uturn' };
    const modOfAngle = (a) => { const x = Math.abs(a), side = a < 0 ? 'left' : 'right';
      return x < 15 ? 'straight' : x < 60 ? `slight ${side}` : x < 135 ? side : x < 170 ? `sharp ${side}` : 'uturn'; };
    function fromTomTom(b) {
      const pts = b.pts;
      if (!pts || pts.length < 2) return null;
      const cum = cumulative(pts);
      // seconds per segment: spread each instruction-to-instruction time over its length
      const ins = b.ins.filter((i) => i.i >= 0 && i.i < pts.length).sort((x, y) => x.i - y.i);
      const dur = new Array(pts.length - 1).fill(0);
      for (let k = 0; k + 1 < ins.length; k++) {
        const i0 = ins[k].i, i1 = ins[k + 1].i, dt = Math.max(0, ins[k + 1].t - ins[k].t), len = (cum[i1] - cum[i0]) || 1;
        for (let i = i0; i < i1; i++) dur[i] = dt * ((cum[i + 1] - cum[i]) / len);
      }
      const steps = [];
      for (const i of ins) {
        const m = TT_MAN[i.m];
        if (!m) continue;                                     // waypoints, ferries…
        const type = m[0], modifier = m[1] || modOfAngle(i.a);
        steps.push({ maneuver: { type, modifier, exit: i.rx || undefined, location: pts[i.i] }, name: i.st, ref: i.rn, destinations: i.sp, exits: i.ex, _i: i.i });
      }
      // lanes: the section just before a manoeuvre, if it's close to it
      for (const sec of b.sec.filter((x) => x.k === 'LANES')) {
        const st = steps.find((x) => x._i >= sec.s && x.maneuver.type !== 'depart');
        if (!st || cum[st._i] - cum[Math.min(sec.e, pts.length - 1)] > 400 || !sec.lanes || sec.lanes.length < 2) continue;
        st.intersections = [{ lanes: sec.lanes.map((l) => {
          const dirs = l.d.map((d) => LANE_DIR[d] || 'straight');
          const f = LANE_DIR[l.f];
          return { valid: !!l.f, indications: f ? [f, ...dirs.filter((d) => d !== f)] : dirs };
        }) }];
      }
      return {
        geometry: { coordinates: pts }, distance: b.summary.len, duration: b.summary.dur,
        legs: [{ steps, annotation: { duration: dur } }],
        extra: { src: 'tomtom', delay: b.summary.delay || 0,
          traffic: b.sec.filter((x) => x.k === 'TRAFFIC').map((x) => ({ s: x.s, e: x.e, mag: x.mag, cat: x.cat, kmh: x.kmh, delay: x.delay, id: x.id })),
          limits: b.sec.filter((x) => x.k === 'SPEED_LIMIT' && x.kmh).map((x) => ({ s: x.s, e: x.e, kmh: x.kmh })) },
      };
    }

    // ----- traffic budget: the server caps everyone at 40% of TomTom's free plan; the phone adds its own limits -----
    const TRAF = {
      DAILY: 20, blockedUntil: 0, lastAt: 0,
      dev: (() => {
        let d = localStorage.getItem(LS('dev'));
        if (!d) { d = [...crypto.getRandomValues(new Uint8Array(10))].map((x) => x.toString(16).padStart(2, '0')).join(''); localStorage.setItem(LS('dev'), d); }
        return d;
      })(),
      used() { try { const c = JSON.parse(localStorage.getItem(LS('ttUse')) || '{}'); return c.day === new Date().toISOString().slice(0, 10) ? c.n : 0; } catch { return 0; } },
      allowed(rerouting) {
        const now = Date.now();
        if (!navigator.onLine || now < this.blockedUntil || this.used() >= this.DAILY) return false;
        if (rerouting && now - this.lastAt < 60000) return false;   // a quick wrong turn: the free router fixes it
        return !new URLSearchParams(location.search).has('notraffic');
      },
      async route(p, t) {
        const now = Date.now();
        this.lastAt = now;
        try { localStorage.setItem(LS('ttUse'), JSON.stringify({ day: new Date().toISOString().slice(0, 10), n: this.used() + 1 })); } catch {}
        const q = new URLSearchParams({ from: `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`, to: `${(+t.place.lat).toFixed(5)},${(+t.place.lon).toFixed(5)}`, dev: this.dev });
        if ((p.speed || 0) > 2 && p.course != null && !isNaN(p.course)) q.set('heading', String(Math.round(norm360(p.course)) % 360));
        const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 12000);
        try {
          const res = await fetch(`/api/route?${q}`, { signal: ctl.signal });
          if (!res.ok) { this.blockedUntil = now + (res.status === 400 ? 10 : 30) * 60000; return null; }
          return fromTomTom(await res.json());
        } catch { this.blockedUntil = now + 5 * 60000; return null; }
        finally { clearTimeout(timer); }
      },
    };
    // the part of the route line between two distances along it
    function subLine(a, b) {
      const A = pointAt(a), B = pointAt(b);
      return [[A[0], A[1]], ...G.route.slice(A[2] + 1, B[2] + 1), [B[0], B[1]]];
    }
    const trafficFresh = () => G.src === 'tomtom' && Date.now() - G.routeWall < 20 * 60000;
    function applyRoute(R, key) {
      G.route = R.coords; G.cum = R.cum; G.durCum = R.durCum; G.steps = R.steps;
      G.routeLen = R.len; G.routeDur = R.dur; G.routeKey = key;
      G.src = R.src || 'osrm'; G.routeWall = R.at || 0; G.traffic = R.traffic || []; G.limits = R.limits || []; G.delay = R.delay || 0;
      el.gTT.hidden = G.src !== 'tomtom';
      G.routeId++; G.nav = freshNav();
      const dest = key.split('|')[0];
      if (G.spokenFor !== dest) { G.spokenFor = dest; G.spoken = new Set(); }
      if (S.pos) onFix(S.pos, performance.now());
    }
    // the last few routes stay on the device, so a trip still has turn-by-turn without signal
    function saveRoute(key, R) {
      try {
        const idx = JSON.parse(localStorage.getItem(LS('routes')) || '[]').filter((k) => k !== key);
        idx.push(key);
        while (idx.length > 6) localStorage.removeItem(LS('route:' + idx.shift()));
        localStorage.setItem(LS('route:' + key), JSON.stringify(R));
        localStorage.setItem(LS('routes'), JSON.stringify(idx));
      } catch {}
    }
    function savedRoute(key, p) {
      try {
        const R = JSON.parse(localStorage.getItem(LS('route:' + key)) || 'null');
        if (R && R.coords && R.coords.length > 1 && nearestOnRoute(p, R.coords).dist < 300) return R;
      } catch {}
      return null;
    }

    async function fetchRoute(refresh) {
      const t = S.target, p = S.pos;
      if (!t || !p || G.fetching) return;
      const prof = travelProfile(t);
      const key = routeKeyFor(t);
      const now = performance.now();
      const rerouting = G.routeKey === key && !!G.route;
      const oldLeft = refresh && G.mins != null ? G.mins * 60 : null;
      if (refresh) {
        if (!rerouting) return;
      } else if (rerouting) {
        if (G.nav.onRoute !== false) return;                          // on the route (or not matched yet)
        if (now - (G.nav.offSince || now) < 3000) return;             // off it for 3 s before re-routing
        if (now - G.routeAt < 6000) return;
      } else if (G.failKey === key && now - G.routeAt < 30000) return; // failed recently
      if (!navigator.onLine) {
        if (!rerouting) { const R = savedRoute(key, p); if (R) { applyRoute(R, key); sync(true); } }
        return;
      }
      // switching back to a place you routed to a moment ago: reuse that traffic route instead of asking again
      if (!rerouting && prof === 'car') {
        const R0 = savedRoute(key, p);
        if (R0 && R0.src === 'tomtom' && Date.now() - R0.at < 180000) { applyRoute(R0, key); G.routeAt = now; sync(true); return; }
      }
      G.fetching = true; G.routeAt = now;
      sync(true);
      let r = null;
      if (prof === 'car' && TRAF.allowed(rerouting && !refresh)) r = await TRAF.route(p, t);
      if (refresh && !r) { G.fetching = false; G.routeWall = Date.now(); return; }   // no traffic update now: keep the route you have
      const ll = `${p.lon.toFixed(6)},${p.lat.toFixed(6)};${t.place.lon},${t.place.lat}`;
      let q = '?overview=full&geometries=geojson&steps=true&annotations=duration';
      // moving: tell the router which way you're facing, so the route starts on your carriageway, not the opposite one
      if (prof === 'car' && (p.speed || 0) > 4 && p.course != null && !isNaN(p.course)) q += `&bearings=${Math.round(norm360(p.course)) % 360},60;`;
      const urls = [`https://routing.openstreetmap.de/routed-${prof}/route/v1/driving/${ll}${q}`];
      if (prof === 'car') urls.push(`https://router.project-osrm.org/route/v1/driving/${ll}${q}`);
      for (const u of r ? [] : urls) {
        const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 9000);
        try {
          const j = await (await fetch(u, { signal: ctl.signal })).json();
          if (j.code === 'Ok' && j.routes && j.routes[0]) { r = j.routes[0]; break; }
        } catch {} finally { clearTimeout(timer); }
      }
      G.fetching = false;
      if (routeKeyFor(S.target) !== key) { fetchRoute(); return; }
      if (r) {
        // the router starts at the nearest road; start the line where you actually are (car park, building…)
        const c0 = r.geometry.coordinates[0], gap = haversine(p.lat, p.lon, c0[1], c0[0]).dist;
        if (gap > 8) {
          r.geometry.coordinates.unshift([p.lon, p.lat]);
          const ann = r.legs[0] && r.legs[0].annotation;
          if (ann && ann.duration) ann.duration.unshift(gap / 4);
          if (r.extra) for (const x of [...r.extra.traffic, ...r.extra.limits]) { x.s++; x.e++; }
        }
        const R = processRoute(r);
        applyRoute(R, key); saveRoute(key, R); G.failKey = null;
        const tmin = Math.round(R.delay / 60);
        if (refresh) {
          if (oldLeft != null && oldLeft - R.dur > 150) voice.say(`Faster route found. It saves ${Math.round((oldLeft - R.dur) / 60)} minutes.`);
        } else if (!rerouting && prof === 'car') {
          voice.say(`Starting route to ${latin(t.place.name) || 'your destination'}. ${Math.max(1, Math.round(R.dur / 60))} minutes${tmin >= 2 ? `, including ${tmin} minutes of traffic` : ''}.`);
        }
      } else if (rerouting) {
        G.nav.offSince = now;                                         // keep the old route, try again shortly
      } else {
        const R = savedRoute(key, p);
        if (R) applyRoute(R, key); else { G.route = null; G.routeKey = null; }
        G.failKey = key;
      }
      sync();
    }

    // match a new GPS fix to the route: how far along it you are, and whether you've left it
    function onFix(p, now) {
      const N = G.nav;
      N.fixAt = p.at; N.fixPerf = now;
      N.speed = p.speed > 0.4 ? p.speed : 0;
      if (!haveRouteNow()) { N.onRoute = null; return; }
      const R = G.route;
      let m = nearestOnRoute(p, R, Math.max(0, N.idx - 3), Math.min(R.length - 1, N.idx + 400)); // near where you were
      if (m.dist > 30) { const f = nearestOnRoute(p, R); if (f.dist < m.dist - 10) m = f; }
      const tol = clamp((p.acc || 10) * 1.5, 25, 60);
      // direction check: GPS position can be 20 m off, but its direction of travel is good once you're moving.
      // Driving against the route (the other carriageway of a divided road, a ramp the wrong way) is off route
      // even when the line is close enough to look like a match.
      // smoothed over the last few fixes: some phones only give a direction worked out from two noisy positions
      let course = null;
      if (p.course != null && !isNaN(p.course) && N.speed > 5 && travelProfile(S.target) === 'car') {
        const k = N.cN ? 0.45 : 1;
        N.cx = (N.cx || 0) * (1 - k) + Math.sin(p.course * RAD) * k; N.cy = (N.cy || 0) * (1 - k) + Math.cos(p.course * RAD) * k;
        N.cN = (N.cN || 0) + 1;
        if (N.cN >= 3 && Math.hypot(N.cx, N.cy) > 0.6) course = norm360(Math.atan2(N.cx, N.cy) * DEG);  // steady enough to trust
      } else { N.cx = N.cy = 0; N.cN = 0; }
      let wrongWay = false;
      if (course != null && m.dist <= tol) {
        const along = (mm) => Math.abs(shortest(bearingAt(alongOf(mm)) - course));
        if (along(m) > 120) {
          // a route that doubles back on itself (a U-turn) has both directions here: look for the matching side
          const alt = nearestOnRoute(p, R, 0, R.length - 1, course);
          if (alt.dist <= tol && along(alt) <= 120) m = alt;
          else wrongWay = true;
        }
      }
      if (wrongWay) {
        N.wrongSince = N.wrongSince || now;
        if (now - N.wrongSince > 2000) { N.onRoute = false; N.offSince = N.offSince || N.wrongSince; N.wrongWay = true; }
        return;                                                    // a couple of seconds' grace: GPS course can flip briefly
      }
      N.wrongSince = null; N.wrongWay = false;
      if (m.dist <= tol) {
        let a = alongOf(m);
        if (N.along != null && a < N.along && N.along - a < 20) a = N.along; // GPS wobbling backwards: hold still
        N.alongFix = a; N.idx = m.idx; N.onRoute = true; N.offSince = null;
        if (N.along == null) N.along = a;
      } else {
        N.onRoute = false;
        N.offSince = N.offSince || now;
      }
    }

    // turn banner, lanes, trip line, route line and voice prompts — runs ~5×/s while there's a route
    function navTick() {
      const t = S.target, p = S.pos;
      if (!t || !p) return false;
      if (isHere(t, p)) {
        el.gTurn.hidden = el.gLanes.hidden = el.gThen.hidden = true; G.nextTurnIn = null;
        setText(el.gStatus, 'YOU HAVE ARRIVED');
        if (ready) map.getSource('route').setData(line([]));
        if (G.arrivedFor !== t.place.id && haveRouteNow()) { G.arrivedFor = t.place.id; voice.say(`You have arrived at ${latin(t.place.name) || 'your destination'}`); }
        return true;
      }
      if (!haveRouteNow()) return false;
      const N = G.nav;
      const total = G.cum[G.cum.length - 1] || 1;
      const along = N.along != null ? N.along : alongOf(nearestOnRoute(p, G.route));
      const here = pointAt(along);
      const remain = Math.max(0, total - along);
      let secs;
      if (G.durCum) {
        const i = here[2], seg = (G.cum[i + 1] - G.cum[i]) || 1;
        secs = G.durCum[G.durCum.length - 1] - (G.durCum[i] + (G.durCum[i + 1] - G.durCum[i]) * clamp((along - G.cum[i]) / seg, 0, 1));
      } else secs = G.routeDur * (remain / total);
      const eta = new Date(Date.now() + secs * 1000);
      const mins = Math.max(1, Math.round(secs / 60));
      G.remain = remain; G.mins = mins;
      const fresh = trafficFresh();
      const ahead = fresh ? G.traffic.filter((x) => x.b > along) : [];
      const delayMin = Math.round(ahead.reduce((n, x) => n + (x.delay || 0), 0) / 60);
      const status = N.onRoute === false
        ? `${N.wrongWay ? 'WRONG DIRECTION' : 'OFF ROUTE'}${G.fetching ? ' · REROUTING…' : ''}`
        : `${mins} MIN  ·  ${delayMin >= 1 ? `<span class="tr">+${delayMin} TRAFFIC</span>  ·  ` : ''}${fmtDist(remain).join(' ').toUpperCase()}  ·  ARRIVE ${eta.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      setHTML(el.gStatus, status);
      if (ready) map.getSource('traffic').setData({ type: 'FeatureCollection', features: ahead.filter((x) => x.mag > 0 || x.cat === 'ROAD_CLOSURE').map((x) => ({
        type: 'Feature', properties: { mag: x.cat === 'ROAD_CLOSURE' ? 4 : x.mag }, geometry: { type: 'LineString', coordinates: subLine(Math.max(x.a, along), x.b) } })) });
      const lim = G.limits.find((l) => along >= l.a - 5 && along < l.b);
      G.limit = travelProfile(t) === 'car' && N.onRoute !== false && lim ? lim.kmh : null;
      // traffic: a fresh picture every 5 minutes while you're driving it (each costs one request from the budget)
      if (travelProfile(t) === 'car' && N.onRoute && N.speed > 3 && !G.fetching && Date.now() - G.routeWall > 5 * 60000) {
        G.routeWall = Date.now(); fetchRoute(true);
      }

      // route line from where you are
      const from = N.onRoute === false ? [p.lon, p.lat] : [G.lon ?? here[0], G.lat ?? here[1]];
      if (ready) map.getSource('route').setData(line([from, ...G.route.slice(here[2] + 1), [t.place.lon, t.place.lat]]));

      // next manoeuvre
      const k = G.steps.findIndex((s) => isManeuver(s) && s.at > along + 3);
      const next = G.steps[k];
      G.nextTurnIn = next ? next.at - along : null;
      if (!next) { el.gTurn.hidden = el.gLanes.hidden = el.gThen.hidden = true; return true; }
      const d = Math.max(0, next.at - along);
      el.gTurn.hidden = false;
      setHTML(el.gTurnIcon, turnIcon(next));
      setText(el.gTurnDist, fmtDist(d).join(' ').toUpperCase());
      setText(el.gTurnRoad, instruction(next));
      const sg = signOf(next);
      const sign = [next.exits ? 'EXIT ' + next.exits.split(';')[0] : '', sg ? [sg.refs, sg.to].filter(Boolean).join(' · ') : ''].filter(Boolean).join('  ');
      el.gTurnSign.hidden = !sign;
      setText(el.gTurnSign, sign);
      // lane arrows (only when some lanes are wrong for this turn — otherwise they say nothing)
      const lanes = next.lanes;
      if (lanes && lanes.length > 1 && lanes.some((l) => !l.valid) && d < 1500) {
        el.gLanes.hidden = false;
        setHTML(el.gLanes, lanes.map((l) => {
          const ind = (l.valid && l.indications.includes(next.modifier) ? next.modifier : l.indications[0]) || 'straight';
          return `<svg viewBox="-20 -20 40 40" class="${l.valid ? '' : 'off'}">${turnIcon({ modifier: ind === 'none' ? 'straight' : ind })}</svg>`;
        }).join(''));
      } else el.gLanes.hidden = true;
      // "then": a second manoeuvre right after this one
      const after = G.steps.slice(k + 1).find(isManeuver);
      const soon = after && after.at - next.at < 150;
      el.gThen.hidden = !soon;
      if (soon) setHTML(el.gThenIcon, turnIcon(after));

      // voice: a jam coming up (not while a turn prompt is due)
      if (N.onRoute && ahead.length && travelProfile(t) === 'car' && (d > 350 || next.type === 'arrive')) {
        const v = Math.max(N.speed, 8), jam = ahead.find((x) => x.a > along && (x.mag >= 2 || /ROAD_WORK|ROAD_CLOSURE/.test(x.cat)));
        const dj = jam ? jam.a - along : Infinity;
        if (jam && dj < Math.max(800, v * 45) && dj > 120 && !G.spoken.has('tr' + jam.id)) {
          G.spoken.add('tr' + jam.id);
          const what = jam.cat === 'ROAD_CLOSURE' ? 'Road closed' : jam.cat === 'ROAD_WORK' ? 'Road works' : jam.mag >= 3 ? 'Heavy traffic' : 'Slow traffic';
          voice.say(`${what} in ${spokenDist(dj)}${jam.b - jam.a > 300 ? `, for ${spokenDist(jam.b - jam.a)}` : ''}`);
        }
      }
      // voice: a heads-up well before the turn, then the instruction just before it
      if (N.onRoute) {
        const car = travelProfile(t) === 'car', v = Math.max(N.speed, car ? 8 : 1.4);
        const farAt = car ? Math.max(400, v * 25) : 120, nearAt = car ? Math.max(60, v * 7) : 25;
        const id = next.loc ? `${next.loc}|${next.type}|${next.modifier}` : `${G.routeId}|${k}`; // same junction = same prompt
        if (next.type === 'arrive') {
          if (d <= nearAt * 1.5 && !G.spoken.has(id)) { G.spoken.add(id); voice.say(`Your destination, ${latin(t.place.name) || ''}, is ahead`); }
        } else if (d <= nearAt && !G.spoken.has(id + 'n')) {
          G.spoken.add(id + 'n'); G.spoken.add(id + 'f');
          voice.say(speech(next) + (soon ? `, then ${speech(after).replace(/^./, (c) => c.toLowerCase())}` : ''));
        } else if (d <= farAt && d > nearAt * 2 && !G.spoken.has(id + 'f')) {
          G.spoken.add(id + 'f');
          voice.say(`In ${spokenDist(d)}, ${speech(next).replace(/^./, (c) => c.toLowerCase())}`);
        }
      }
      return true;
    }

    // push target, places and route to the map; update the turn banner and trip line
    function sync(skipFetch) {
      if (S.view !== 'game') return;
      const t = S.target, p = S.pos;
      const prof = travelProfile(t);
      for (const b of document.querySelectorAll('.g-travel button')) b.setAttribute('aria-pressed', String(b.dataset.travel === prof));

      if (ready) {
        const key = `${S.mode}|${S.places[S.mode].size}`;
        if (key !== G.placesKey) {
          G.placesKey = key;
          const features = [...S.places[S.mode].values()].map((pl) => ({
            type: 'Feature', properties: { id: pl.id, name: pl.name, color: MODE_COLOR[S.mode] },
            geometry: { type: 'Point', coordinates: [pl.lon, pl.lat] },
          }));
          map.getSource('places').setData({ type: 'FeatureCollection', features });
        }
        map.getSource('target').setData(pointFC(t ? t.place : null));
      }

      if (!navTick()) {
        G.remain = null;
        el.gTurn.hidden = el.gLanes.hidden = el.gThen.hidden = true;
        G.nextTurnIn = null;
        let status = '', coords = [];
        if (!p) status = 'WAITING FOR GPS';
        else if (t) {
          coords = [[p.lon, p.lat], [t.place.lon, t.place.lat]];
          status = G.fetching ? 'PLOTTING ROUTE…' : navigator.onLine ? 'NO ROUTE FOUND · STRAIGHT LINE' : 'OFFLINE · STRAIGHT LINE';
        }
        setText(el.gStatus, status);
        if (ready) map.getSource('route').setData(line(coords));
      }
      if (!skipFetch) fetchRoute();
    }

    function frame(t, dt, h) {
      const tgt = S.target, p = S.pos;
      if (!ready || !p) return;
      const N = G.nav;
      // first real fix (map opened at your last spot or a default), or a big jump: go straight there
      if (G.placeholder || Math.abs(p.lat - G.lat) + Math.abs(p.lon - G.lon) > 0.004) {
        G.placeholder = false;
        G.lat = p.lat; G.lon = p.lon;
        if (G.follow) map.jumpTo({ center: [p.lon, p.lat] });
      }
      if (p.at !== N.fixAt) onFix(p, t);
      else if (t - N.fixPerf > 4000) N.speed = 0;   // no fixes for a while: you've stopped (phones only report movement)

      const compass = h != null;
      let hdgWant = compass ? norm360(-anim.dial) : (N.hdg ?? 0);
      const onRoute = haveRouteNow() && N.onRoute;
      if (onRoute) {
        // snapped to the road; between fixes keep rolling forward at your speed (dead reckoning)
        const total = G.cum[G.cum.length - 1];
        const want = Math.min(total, N.alongFix + N.speed * Math.min(2.5, (t - N.fixPerf) / 1000));
        N.along += (want - N.along) * (1 - Math.exp(-dt / 220));
        const pt = pointAt(N.along);
        G.lon = pt[0]; G.lat = pt[1];
        if (N.speed > 2.5 || !compass) hdgWant = bearingAt(N.along);   // driving: the road's direction, not the phone's
      } else {
        let tl = p.lat, tn = p.lon;
        if (N.speed > 1.5 && p.course != null && !isNaN(p.course)) {
          const m = N.speed * Math.min(2, (t - N.fixPerf) / 1000);
          tl += m * Math.cos(p.course * RAD) / 110540;
          tn += m * Math.sin(p.course * RAD) / (111320 * Math.cos(p.lat * RAD));
          if (N.speed > 2.5 || !compass) hdgWant = p.course;
        }
        const kp = 1 - Math.exp(-dt / 350);
        G.lat += (tl - G.lat) * kp; G.lon += (tn - G.lon) * kp;
      }
      if (N.hdg == null) N.hdg = hdgWant;
      N.hdg = norm360(N.hdg + shortest(hdgWant - N.hdg) * (1 - Math.exp(-dt / 180)));
      const heading = N.hdg;
      player.setLngLat([G.lon, G.lat]);
      player.setRotation(heading);
      G.orbit.style.display = tgt ? '' : 'none';
      if (tgt) G.orbit.style.transform = `rotate(${shortest(tgt.bearing - heading).toFixed(2)}deg)`;

      if (t - G.tickAt > 200) {
        G.tickAt = t;
        navTick();
        const kmh = Math.round(N.speed * 3.6);
        el.gSpeed.hidden = !(kmh >= 3);
        setText(el.gSpeedNum, String(kmh));
        const lim = haveRouteNow() ? G.limit : null;
        el.gLimit.hidden = !lim;
        if (lim) setText(el.gLimitNum, String(lim));
        el.gSpeed.classList.toggle('over', !!lim && kmh > lim + 5);
      }

      if (G.follow && !G.touching && t > (G.resumeAt || 0)) {
        let zt = 16.6, pitch = 52, top = innerHeight * 0.28;
        const kmh = N.speed * 3.6;
        if (G.mini) {
          // minimap: almost top-down, you a little below centre, zooming out as you speed up
          // street level like a game minimap: the waypoint arrow on the rim shows where far targets are
          const moving = kmh > 8;
          zt = moving ? clamp(17.4 - 0.6 * Math.log2(Math.max(kmh, 20) / 20), 15.7, 17.4) : 17.2;
          if (moving && G.nextTurnIn != null && G.nextTurnIn < 250) zt += 0.4;
          // tilted forward like a driver's eye line, you low on screen so most of it shows the road ahead
          pitch = moving ? 50 : 40; top = innerHeight * (moving ? 0.46 : 0.36);
        } else if (onRoute && kmh > 8) {
          // like a car nav app: zoom out with speed, in for the next turn, you low on screen looking ahead
          zt = clamp(17.3 - 0.75 * Math.log2(Math.max(kmh, 20) / 20), 15, 17.3);
          if (G.nextTurnIn != null && G.nextTurnIn < 180) zt += 0.5;
          pitch = 58; top = innerHeight * 0.4;
        } else if (tgt) {
          const mpp = tgt.dist / (Math.min(innerWidth, innerHeight) * 0.42);
          zt = clamp(Math.log2(156543.03 * Math.cos(G.lat * RAD) / Math.max(mpp, 0.01)), 13, 17.4);
        }
        G.zoom += (zt - G.zoom) * (1 - Math.exp(-dt / 700));
        G.pitch = G.pitch == null ? pitch : G.pitch + (pitch - G.pitch) * (1 - Math.exp(-dt / 700));
        G.top = G.top == null ? top : G.top + (top - G.top) * (1 - Math.exp(-dt / 700));
        const want = { lon: G.lon, lat: G.lat, zoom: G.zoom, bearing: heading, pitch: G.pitch, top: G.top };
        let cam = want;
        if (G.blend) { // ease back from wherever the user left the camera
          const e = easeOut(clamp((t - G.blend.t0) / 700, 0, 1)), f = G.blend.from;
          cam = {
            lon: lerp(f.lon, want.lon, e), lat: lerp(f.lat, want.lat, e), zoom: lerp(f.zoom, want.zoom, e),
            bearing: f.bearing + shortest(want.bearing - f.bearing) * e, pitch: lerp(f.pitch, want.pitch, e), top: lerp(f.top, want.top, e),
          };
          if (e >= 1) G.blend = null;
        }
        map.jumpTo({ center: [cam.lon, cam.lat], zoom: cam.zoom, bearing: cam.bearing, pitch: cam.pitch,
                     padding: { top: cam.top, bottom: 0, left: 0, right: 0 } });
      }

      // pulsing waypoint
      if (t - G.lastPulse > 33) {
        G.lastPulse = t;
        const ph = (t % 1600) / 1600;
        map.setPaintProperty('target-pulse', 'circle-radius', 12 + ph * 26);
        map.setPaintProperty('target-pulse', 'circle-opacity', 0.45 * (1 - ph));
      }

      const W = innerWidth, H = innerHeight;
      const box = G.mini ? miniBox() : null;
      const me0 = map.project([G.lon, G.lat]);
      let north = null;
      if (G.mini) { // north marker riding the minimap's rim, sliding past anything on screen
        if (t - (G.mmAt || 0) > 200) { G.mmAt = t; miniHud(tgt, p); }
        const [nx, ny] = onRim(...edgeAt(me0.x, me0.y, -map.getBearing(), box.L, box.R, box.T, box.B), 15, box, 'n');
        north = { left: nx - 15, right: nx + 15, top: ny - 15, bottom: ny + 15 };
        el.mmNorth.style.transform = `translate(${nx.toFixed(1)}px, ${ny.toFixed(1)}px)`;
      }

      // waypoint off-screen → pink arrow on the screen edge pointing the way
      if (tgt) {
        const { L, R, T, B } = box || { L: 44, R: W - 44, T: 170, B: H - 190 };
        const me = map.project([G.lon, G.lat]);
        const sp = map.project([tgt.place.lon, tgt.place.lat]);
        let a;
        if (G.follow) a = shortest(tgt.bearing - map.getBearing());
        else a = Math.atan2(sp.x - me.x, -(sp.y - me.y)) * DEG;
        const facingAway = G.follow && Math.abs(a) > 100;
        const onScreen = !facingAway && sp.x > L && sp.x < R && sp.y > T && sp.y < B;
        if (onScreen) { el.gEdge.style.display = 'none'; }
        else {
          const r = G.mini ? 17 : 30;   // portrait: the arrow plus its distance label
          const [ex, ey] = onRim(...edgeAt(me.x, me.y, a, L, R, T, B), r, { L, R, T, B }, 'e', north);
          el.gEdge.style.display = 'block';
          el.gEdge.style.transform = `translate(${ex.toFixed(1)}px, ${ey.toFixed(1)}px)`;
          el.gEdge.firstElementChild.style.transform = `rotate(${a.toFixed(1)}deg)`;
          setText(el.gEdgeDist, fmtDist(tgt.dist).join(' ').toUpperCase());
        }
      } else {
        el.gEdge.style.display = 'none';
      }
    }

    // where a ray from (ox, oy) heading `deg` (0 = up) leaves the rectangle
    function edgeAt(ox, oy, deg, L, R, T, B) {
      ox = clamp(ox, L, R); oy = clamp(oy, T, B);
      const dx = Math.sin(deg * RAD), dy = -Math.cos(deg * RAD);
      let s = Infinity;
      if (dx > 1e-6) s = Math.min(s, (R - ox) / dx); else if (dx < -1e-6) s = Math.min(s, (L - ox) / dx);
      if (dy > 1e-6) s = Math.min(s, (B - oy) / dy); else if (dy < -1e-6) s = Math.min(s, (T - oy) / dy);
      if (!isFinite(s)) s = 0;
      return [ox + dx * s, oy + dy * s];
    }
    // ----- keep the moving rim markers (N, waypoint arrow) clear of the HUD -----
    let obst = [], obstAt = 0;
    function obstacles() {
      const now = performance.now();
      if (now - obstAt < 200) return obst;
      obstAt = now;
      const list = G.mini
        ? [el.mmTurn, el.mmLanes, el.mmDest, el.mmSpeed, el.mmLimit, el.gVoice, el.gRecenter]
        : [el.gTag, el.gName, el.gDist, el.gTurn, el.gLanes, el.gThen, el.gSpeed, el.gLimit, el.gVoice, el.gRecenter, document.querySelector('.g-trip')];
      obst = [];
      for (const n of list) {
        if (!n || n.hidden) continue;
        const r = n.getBoundingClientRect();
        if (r.width && r.height) obst.push(r);
      }
      return obst;
    }
    // position on the rim ↔ distance travelled clockwise from the top-left corner
    function rimS(x, y, b) {
      const w = b.R - b.L, h = b.B - b.T;
      if (Math.abs(y - b.T) < 0.5) return x - b.L;
      if (Math.abs(x - b.R) < 0.5) return w + (y - b.T);
      if (Math.abs(y - b.B) < 0.5) return w + h + (b.R - x);
      return 2 * w + h + (b.B - y);
    }
    function rimXY(sv, b) {
      const w = b.R - b.L, h = b.B - b.T, P = 2 * (w + h);
      sv = ((sv % P) + P) % P;
      if (sv < w) return [b.L + sv, b.T];
      if (sv < w + h) return [b.R, b.T + sv - w];
      if (sv < 2 * w + h) return [b.R - (sv - w - h), b.B];
      return [b.L, b.B - (sv - 2 * w - h)];
    }
    const hits = (x, y, r, o) => x + r > o.left - 4 && x - r < o.right + 4 && y + r > o.top - 4 && y - r < o.bottom + 4;
    const rimSide = {};
    function onRim(x, y, r, b, key, extra) {
      const obs = extra ? [...obstacles(), extra] : obstacles();
      const free = (px, py) => !obs.some((o) => hits(px, py, r, o));
      if (free(x, y)) { rimSide[key] = 0; return [x, y]; }
      const s0 = rimS(x, y, b), P = 2 * ((b.R - b.L) + (b.B - b.T));
      const pref = rimSide[key] || 1;
      for (let d = 4; d < P / 2; d += 4) {
        for (const dir of [pref, -pref]) {          // keep to the side it was already on, so it doesn't flip back and forth
          const [px, py] = rimXY(s0 + dir * d, b);
          if (free(px, py)) { rimSide[key] = dir; return [px, py]; }
        }
      }
      return [x, y];
    }
    // landscape, bottom-right corner: re-center, speed and speed limit stack up; whatever is hidden leaves no gap
    function miniStack() {
      let b = 14;
      for (const [n, h] of [[el.gRecenter, 32], [el.mmSpeed, 24], [el.mmLimit, 38]]) {
        if (n.hidden) continue;
        n.style.bottom = `calc(max(8px, env(safe-area-inset-bottom)) + ${b}px)`;
        b += h + 10;
      }
    }

    let boxCache = null;
    function miniBox() {
      const W = innerWidth, H = innerHeight;
      if (!boxCache || boxCache.W !== W || boxCache.H !== H) {
        const r = document.querySelector('.mm-frame').getBoundingClientRect(), m = 22;
        boxCache = { W, H, L: r.left + m, R: r.right - m, T: r.top + m, B: r.bottom - m };
      }
      return boxCache;
    }
    // minimap text: next turn, destination + distance/time, speed
    function miniHud(tgt, p) {
      const turn = !el.gTurn.hidden;
      el.mmTurn.hidden = !turn;
      if (turn) { setHTML(el.mmTurnIcon, el.gTurnIcon.innerHTML); setText(el.mmTurnDist, el.gTurnDist.textContent); }
      el.mmDest.hidden = !tgt;
      if (tgt) {
        const col = MODE_COLOR[S.mode] || PINK;
        el.mmDot.style.background = col; el.mmDot.style.boxShadow = `0 0 6px ${col}`;
        setText(el.mmName, tgt.place.name);
        const here = isHere(tgt, p);
        setText(el.mmDist, here ? 'ARRIVED' : G.remain != null
          ? `${fmtDist(G.remain).join(' ').toUpperCase()} · ${G.mins} MIN`
          : fmtDist(tgt.dist).join(' ').toUpperCase());
      }
      const kmh = Math.round(G.nav.speed * 3.6);
      el.mmSpeed.hidden = kmh < 3;
      if (kmh >= 3) setHTML(el.mmSpeed, `${kmh}<small>KM/H</small>`);
      const lanes = turn && !el.gLanes.hidden;
      el.mmLanes.hidden = !lanes;
      if (lanes) setHTML(el.mmLanes, el.gLanes.innerHTML);
      const lim = haveRouteNow() ? G.limit : null;
      el.mmLimit.hidden = !lim;
      if (lim) setText(el.mmLimit, String(lim));
      el.mmSpeed.classList.toggle('over', !!lim && kmh > lim + 5);
      miniStack();
    }

    if (new URLSearchParams(location.search).has('debug')) {
      window.__map = () => map;
      window.__nav = () => ({ mini: G.mini, tiles: map && map.areTilesLoaded(), center: map && map.getCenter(), pitch: map && map.getPitch(), lat: G.lat, lon: G.lon, along: G.nav.along, onRoute: G.nav.onRoute, wrongWay: G.nav.wrongWay, hdg: G.nav.hdg, speed: G.nav.speed,
                              zoom: map && map.getZoom(), routePts: G.route && G.route.length, routeId: G.routeId, route: G.route, src: G.src, limit: G.limit, traffic: G.traffic.length });
    }
    const pickerStyle = () => {
      const st = JSON.parse(JSON.stringify(STYLE));
      st.layers = st.layers.filter((l) => l.id !== 'buildings');   // flat map: easier to see your door
      return st;
    };
    return { show, sync, frame, recenter, clearPin, setMini, loadLib, pickerStyle, resize: () => { boxCache = null; if (map) map.resize(); } };
  })();

  // ---------- homes, dropped pin, toast ----------
  let toastTimer = null;
  function toast(msg) {
    setText(el.toast, msg);
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 1800);
  }

  function addHome(name, lat, lon, addr) {
    const p = { id: 'h' + Date.now(), lat: +(+lat).toFixed(6), lon: +(+lon).toFixed(6), name: (name || 'Home').trim() || 'Home', addr: addr || '', hours: '', src: 'mine' };
    const list = mine('home'); list.push(p);
    localStorage.setItem(LS('mine:home'), JSON.stringify(list));
    addPlace('home', p);
    renderHomes();
    recompute();
    toast(`Saved “${p.name}”`);
    return p;
  }

  const HOUSE = '<svg class="home-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.5 12 4l9 7.5M6 10v9.5h4.5V15h3v4.5H18V10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON = {
    house: '<svg viewBox="0 0 24 24"><path d="M3 11.5 12 4l9 7.5M6 10v9.5h4.5V15h3v4.5H18V10" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    building: '<svg viewBox="0 0 24 24"><path d="M6 21V4h9v17M15 9h4v12M3 21h18M9 8h3M9 12h3M9 16h3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    street: '<svg viewBox="0 0 24 24"><path d="M8 3 5 21M16 3l3 18M12 4v3M12 11v3M12 18v2" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    area: '<svg viewBox="0 0 24 24"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="12" cy="9.5" r="2.5" fill="currentColor"/></svg>',
    coords: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    here: '<svg viewBox="0 0 24 24"><path d="M20 4 4 11l7 2 2 7z" fill="currentColor"/></svg>',
    info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="7.6" r="1.3" fill="currentColor"/></svg>',
  };
  const noArabic = (t) => (t && !/[\u0590-\u08ff]/.test(t) ? t : '');
  const distTo = (lat, lon) => (S.pos ? fmtDist(vincenty(S.pos.lat, S.pos.lon, lat, lon).dist).join(' ') : '');

  function saveHomes(list) { localStorage.setItem(LS('mine:home'), JSON.stringify(list)); }
  function addHome(name, lat, lon, addr) {
    const p = { id: 'h' + Date.now(), lat: +(+lat).toFixed(6), lon: +(+lon).toFixed(6), name: (name || 'Home').trim() || 'Home', addr: addr || '', hours: '', src: 'mine' };
    const list = mine('home'); list.push(p);
    saveHomes(list);
    addPlace('home', p);
    renderHomes();
    recompute();
    toast(`Saved “${p.name}”`);
    return p;
  }
  function updateHome(id, patch) {
    const list = mine('home').map((h) => (h.id === id ? { ...h, ...patch, lat: +(+patch.lat).toFixed(6), lon: +(+patch.lon).toFixed(6) } : h));
    saveHomes(list);
    const h = list.find((x) => x.id === id);
    if (h) S.places.home.set(id, h);
    renderHomes();
    recompute();
    toast(`Saved “${h ? h.name : 'Home'}”`);
  }
  // "Home", then "Home 2", "Home 3"… so new homes are told apart
  function nextHomeName() {
    const names = new Set(mine('home').map((h) => h.name));
    if (!names.has('Home')) return 'Home';
    for (let i = 2; ; i++) if (!names.has(`Home ${i}`)) return `Home ${i}`;
  }

  function renderHomes() {
    const homes = mine('home');
    el.homesEmpty.hidden = homes.length > 0;
    el.homeList.innerHTML = '';
    for (const h of homes) {
      const li = document.createElement('li');
      li.setAttribute('role', 'button'); li.tabIndex = 0;
      li.innerHTML = `<span class="badge">${ICON.house}</span><div style="min-width:0"><div class="li-name"></div><div class="li-meta two"></div></div>` +
                     `<span class="li-dist"></span><button type="button" class="li-info" aria-label="Edit ${esc(h.name)}">${ICON.info}</button>`;
      li.querySelector('.li-name').textContent = h.name;
      li.querySelector('.li-meta').textContent = h.addr || `${h.lat.toFixed(5)}, ${h.lon.toFixed(5)}`;
      li.querySelector('.li-dist').textContent = distTo(h.lat, h.lon);
      li.querySelector('.li-info').onclick = (ev) => { ev.stopPropagation(); openHomeEditor(h); };
      li.onclick = () => goHome(h.id);
      li.onkeydown = (ev) => { if (ev.key === 'Enter') goHome(h.id); };
      el.homeList.appendChild(li);
    }
    el.homeHereMeta.textContent = S.pos ? `Save where you are now · ±${Math.round(S.pos.acc)} m` : 'Waiting for your location…';
  }
  function goHome(id) {
    S.mode = 'home'; S.custom = null; S.pinned = id || null;
    localStorage.setItem(LS('mode'), S.mode);
    settings.set(null);
    recompute();
  }

  // ----- the three pages of the Homes sheet: browse (your homes), find (search results), edit (place the pin) -----
  let homesMode = 'browse';
  function homesPage(mode) {
    homesMode = mode;
    const edit = mode === 'edit';
    el.homeBrowse.hidden = mode !== 'browse';
    el.homeFind.hidden = mode !== 'find';
    el.homeEdit.hidden = !edit;
    el.settingsSheet.classList.toggle('editing', edit);
    el.homesBack.hidden = !edit; el.homesBackSpacer.hidden = edit;
    el.homeSave.hidden = !edit; el.homesClose.hidden = edit;
    el.homeCancel.hidden = mode !== 'find' && document.activeElement !== el.homeSearch;
    setText(el.settingsTitle, edit ? (H.editing && H.editing.id ? 'Edit Home' : 'New Home') : 'Homes');
    if (mode === 'browse') { el.homeSearch.value = ''; el.homeClear.hidden = true; renderHomes(); }
    el.homesScroll.scrollTop = 0;
  }

  // ----- search -----
  let searchTimer = null, searchSeq = 0;
  const statusRow = (html) => { el.homeResults.innerHTML = `<li class="status">${html}</li>`; };
  function highlight(text, q) {
    const words = q.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
    let out = esc(text);
    for (const w of words) out = out.replace(new RegExp(`(${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig'), '<mark>$1</mark>');
    return out;
  }
  // "25.0785, 55.1335" or a Google / Apple Maps link → a coordinate result
  function parseCoords(q) {
    const m = q.match(/@(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/) || q.match(/[?&](?:q|ll|query|daddr)=(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/) ||
              q.match(/^\s*(-?\d{1,2}\.\d{3,})\s*[, ]\s*(-?\d{1,3}\.\d{3,})\s*$/);
    if (!m) return null;
    const lat = +m[1], lon = +m[2];
    return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
  }
  function resultRow(icon, badge, title, sub, lat, lon, onPick) {
    const li = document.createElement('li');
    li.setAttribute('role', 'button'); li.tabIndex = 0;
    li.innerHTML = `<span class="badge ${badge}">${icon}</span><div style="min-width:0"><div class="li-name">${title}</div><div class="li-meta"></div></div><span class="li-dist"></span>`;
    li.querySelector('.li-meta').textContent = sub;
    li.querySelector('.li-dist').textContent = lat != null ? distTo(lat, lon) : '';
    li.onclick = onPick;
    li.onkeydown = (ev) => { if (ev.key === 'Enter') onPick(); };
    el.homeResults.appendChild(li);
  }
  function describe(pr) {
    const title = pr.name || [pr.housenumber, pr.street].filter(Boolean).join(' ') || pr.district || pr.locality || 'Location';
    const parts = [pr.name ? [pr.housenumber, pr.street].filter(Boolean).join(' ') : '', pr.district || pr.locality, noArabic(pr.city) || noArabic(pr.state)];
    if (pr.country && pr.country !== 'United Arab Emirates') parts.push(pr.country);
    const sub = [...new Set(parts.filter((x) => x && x !== title))].join(', ');
    const kind = pr.type === 'house' ? (pr.osm_key === 'building' || /tower|building|residence|apartment/i.test(pr.name || '') ? 'building' : 'house')
               : pr.type === 'street' ? 'street' : 'area';
    return { title, sub, kind };
  }
  // Photon (search as you type) is the main service. When it's down, OpenStreetMap's own search (Nominatim) takes over,
  // but only for searches you submit: its rules don't allow search-as-you-type.
  let photonDownUntil = 0;
  const NOM = 'https://nominatim.openstreetmap.org';
  function fromNominatim(r) {   // → the same shape Photon answers with
    const a = r.address || {};
    const type = r.category === 'highway' ? 'street' : (r.category === 'place' || r.category === 'boundary') ? 'district' : 'house';
    return { geometry: { coordinates: [+r.lon, +r.lat] }, properties: {
      name: r.name || '', street: a.road || '', housenumber: a.house_number || '', district: a.suburb || a.neighbourhood || a.quarter || a.city_district || '',
      city: a.city || a.town || a.village || (a.state || '').replace(/ Emirate$/, ''), state: '', country: a.country || '', type, osm_key: r.category } };
  }
  async function getJSON(url, ms) {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), ms);
    try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) throw new Error(r.status); return await r.json(); }
    finally { clearTimeout(timer); }
  }
  function homeSearch(explicit) {
    clearTimeout(searchTimer);
    const q = el.homeSearch.value.trim();
    el.homeClear.hidden = !el.homeSearch.value;
    if (!q) { homesPage('browse'); el.homeCancel.hidden = document.activeElement !== el.homeSearch; return; }
    if (homesMode !== 'find') homesPage('find');
    el.homeCancel.hidden = false;
    const c = parseCoords(q);
    if (c) {
      el.homeResults.innerHTML = '';
      resultRow(ICON.coords, 'gray', 'Coordinates', `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`, c.lat, c.lon,
        () => openHomeEditor({ lat: c.lat, lon: c.lon, addr: '' }));
      return;
    }
    if (q.length < 2) { statusRow('Keep typing…'); return; }
    const backup = Date.now() < photonDownUntil;
    if (backup && !explicit) { statusRow('Tap <b>Search</b> on the keyboard to look it up.'); return; }
    statusRow('<span class="spinner"></span>Searching…');
    searchTimer = setTimeout(async () => {
      const seq = ++searchSeq;
      let feats = null;
      if (!backup) {
        const bias = S.pos ? `&lat=${S.pos.lat.toFixed(3)}&lon=${S.pos.lon.toFixed(3)}&location_bias_scale=0.1` : '';
        try { feats = (await getJSON(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lang=en${bias}`, 5000)).features || []; }
        catch { if (navigator.onLine) photonDownUntil = Date.now() + 5 * 60000; }
      }
      if (!feats && navigator.onLine && (explicit || backup)) {
        const vb = S.pos ? `&viewbox=${(S.pos.lon - 0.6).toFixed(2)},${(S.pos.lat + 0.6).toFixed(2)},${(S.pos.lon + 0.6).toFixed(2)},${(S.pos.lat - 0.6).toFixed(2)}` : '';
        try { feats = (await getJSON(`${NOM}/search?q=${encodeURIComponent(q)}&format=jsonv2&addressdetails=1&limit=8&accept-language=en${vb}`, 8000)).map(fromNominatim); }
        catch { feats = null; }
      }
      if (seq !== searchSeq) return;
      el.homeResults.innerHTML = '';
      if (!feats) {
        statusRow(!navigator.onLine ? 'You’re offline. Search needs an internet connection.'
          : explicit ? 'Search isn’t responding. Try again in a moment.' : 'Tap <b>Search</b> on the keyboard to look it up.');
        return;
      }
      if (S.pos) {
        const far = (f) => vincenty(S.pos.lat, S.pos.lon, f.geometry.coordinates[1], f.geometry.coordinates[0]).dist > 400000;
        const near = feats.filter((f) => !far(f));
        if (near.length) feats = near;
      }
      const seen = new Set();
      for (const f of feats) {
        const [lon, lat] = f.geometry.coordinates;
        const d = describe(f.properties || {});
        const k = d.title + '|' + d.sub;
        if (seen.has(k)) continue;
        seen.add(k);
        const badge = d.kind === 'street' ? 'gray' : d.kind === 'area' ? 'red' : '';
        resultRow(ICON[d.kind], badge, highlight(d.title, q), d.sub, lat, lon,
          () => openHomeEditor({ lat, lon, addr: [d.title, d.sub].filter(Boolean).join(', '), fromSearch: true }));
      }
      if (!seen.size) statusRow(`No results for “${esc(q)}”. Try the building or community name.`);
    }, 300);
  }

  // ----- new / edit home: a small map with a fixed pin, you drag the map under it -----
  const H = { editing: null, pick: null, revSeq: 0, revTimer: null };
  async function openHomeEditor(h) {
    H.editing = { ...h, lat0: h.lat, lon0: h.lon };
    el.homeSearch.blur();
    homesPage('edit');
    el.homeName.value = h.id ? h.name : nextHomeName();
    markChip();
    el.homeDeleteWrap.hidden = !h.id;
    setText(el.editAddr, h.addr || 'Finding the address…');
    pickMeta(h.lat, h.lon);
    if (!h.addr) reverse(h.lat, h.lon);
    if (settings.state !== 'large') settings.set('large');
    try {
      await game.loadLib();
      TILES.register();
      if (!H.pick) {
        H.pick = new maplibregl.Map({
          container: el.pickMap, style: game.pickerStyle(), center: [h.lon, h.lat], zoom: 17.3,
          attributionControl: false, fadeDuration: 0, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0,
          pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        });
        H.pick.touchZoomRotate.disableRotation();
        const wrap = el.pickMap.parentElement;
        H.pick.on('movestart', (e) => { if (e.originalEvent) wrap.classList.add('moving'); });
        H.pick.on('move', () => { const c = H.pick.getCenter(); pickMeta(c.lat, c.lng); });
        H.pick.on('moveend', (e) => {
          wrap.classList.remove('moving');
          if (!e.originalEvent || !H.editing) return;
          const c = H.pick.getCenter();
          if (!H.editing.addr || vincenty(c.lat, c.lng, H.editing.lat0, H.editing.lon0).dist > (H.editing.fromSearch ? 120 : 25)) {
            clearTimeout(H.revTimer); H.revTimer = setTimeout(() => reverse(c.lat, c.lng), 450);
          }
        });
      } else {
        H.pick.jumpTo({ center: [h.lon, h.lat], zoom: 17.3 });
      }
      setTimeout(() => H.pick && H.pick.resize(), 60);
      setTimeout(() => H.pick && H.pick.resize(), 450);   // after the sheet finishes growing
    } catch { setText(el.editMeta, 'Map unavailable offline. The pin stays where you picked.'); }
  }
  function pickMeta(lat, lon) {
    const d = distTo(lat, lon);
    setText(el.editMeta, `${lat.toFixed(5)}, ${lon.toFixed(5)}${d ? `  ·  ${d} from you` : ''}`);
  }
  async function reverse(lat, lon) {
    const seq = ++H.revSeq;
    setText(el.editAddr, 'Finding the address…');
    let addr = '';
    try {
      let f = null;
      if (Date.now() >= photonDownUntil) {
        try { const j = await getJSON(`https://photon.komoot.io/reverse?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&lang=en&limit=1`, 5000); f = j.features && j.features[0]; }
        catch { photonDownUntil = Date.now() + 5 * 60000; }
      }
      if (!f && Date.now() < photonDownUntil) {
        const r = await getJSON(`${NOM}/reverse?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&format=jsonv2&zoom=18&addressdetails=1&accept-language=en`, 8000);
        if (r && !r.error) f = fromNominatim(r);
      }
      if (f) {
        const pr = { ...(f.properties || {}) };
        // a shop or restaurant next door isn't your address: keep buildings and places, drop other names
        if (pr.name && !['building', 'place', 'highway', 'landuse'].includes(pr.osm_key)) delete pr.name;
        const d = describe(pr);
        addr = [d.title, d.sub].filter(Boolean).join(', ');
      }
    } catch {}
    if (seq !== H.revSeq || !H.editing) return;
    H.editing.addr = addr;
    setText(el.editAddr, addr || 'Address unknown, but the pin is what counts');
  }
  function markChip() {
    for (const b of el.nameChips.children) b.classList.toggle('on', b.textContent === el.homeName.value.trim());
  }
  function saveHomeEdit() {
    const e = H.editing;
    if (!e) return;
    const c = H.pick && !el.homeEdit.hidden ? H.pick.getCenter() : { lat: e.lat, lng: e.lon };
    const name = el.homeName.value.trim() || 'Home';
    if (e.id) updateHome(e.id, { name, lat: c.lat, lon: c.lng, addr: e.addr || '' });
    else addHome(name, c.lat, c.lng, e.addr || '');
    H.editing = null;
    homesPage('browse');
  }

    function openPinSheet() {
    const p = S.pin;
    const d = S.pos ? `  ·  ${fmtDist(vincenty(S.pos.lat, S.pos.lon, p.lat, p.lon).dist).join(' ')} away` : '';
    setText(el.pinMeta, `${dms(p.lat, 'N', 'S')}  ${dms(p.lon, 'E', 'W')}${d}`);
    el.pinHomeName.value = 'Home';
    pinSheet.set('medium');
  }

  function removeMine(id, mode = S.mode) {
    const list = mine(mode).filter((p) => p.id !== id);
    localStorage.setItem(LS(`mine:${mode}`), JSON.stringify(list));
    S.places[mode].delete(id);
    if (S.pinned === id) S.pinned = null;
    recompute();
  }

  // ---------- save the map around you for offline use ----------
  let savingOffline = false;
  function offlineSub() {
    try {
      const o = JSON.parse(localStorage.getItem(LS('offline')) || 'null');
      if (o) {
        const where = S.pos ? ` · ${fmtDist(haversine(S.pos.lat, S.pos.lon, o.lat, o.lon).dist).join(' ')} away` : '';
        setText(el.menuOfflineSub, `Saved ${new Date(o.at).toLocaleDateString([], { day: 'numeric', month: 'short' })}${where} · tap to update`);
        return;
      }
    } catch {}
    setText(el.menuOfflineSub, '15 km around you');
  }
  async function saveOffline() {
    if (savingOffline) return;
    if (!S.pos) { toast('Waiting for your location…'); return; }
    if (!navigator.onLine) { toast('Connect to the internet to save the map'); return; }
    savingOffline = true;
    const { lat, lon } = S.pos;
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch {}
    toast('Saving map…');
    try {
      const r = await TILES.download(lat, lon, 15, (done, total) => toast(`Saving map… ${Math.round(done / total * 100)}%`));
      localStorage.setItem(LS('offline'), JSON.stringify({ lat, lon, at: Date.now() }));
      toast(r.failed ? `Map saved, but ${r.failed} pieces failed. Try again later.` : 'Map saved. It works offline within 15 km.');
    } catch {
      toast('Couldn\u2019t save the map. Try again later.');
    }
    savingOffline = false;
    offlineSub();
  }

  // ---------- options menu: iOS-style pull-down from the ••• button ----------
  let menuOpen = false;
  function openMenu() {
    if (menuOpen) return;
    menuOpen = true;
    offlineSub();
    el.menu.classList.add('open');
    el.menu.setAttribute('aria-hidden', 'false');
    el.settingsBtn.setAttribute('aria-expanded', 'true');
    el.menuCatcher.hidden = false;
    haptic(8);
  }
  function closeMenu() {
    if (!menuOpen) return;
    menuOpen = false;
    el.menu.classList.remove('open');
    el.menu.setAttribute('aria-hidden', 'true');
    el.settingsBtn.setAttribute('aria-expanded', 'false');
    el.menuCatcher.hidden = true;
    el.menu.querySelectorAll('.hl').forEach((b) => b.classList.remove('hl'));
  }
  function menuAction(btn) {
    if (!btn) return;
    if (btn.dataset.view) {
      setView(btn.dataset.view);           // checkmark moves instantly…
      haptic(8);
      setTimeout(closeMenu, 140);          // …then the menu tucks away
    } else if (btn === el.menuOffline) {
      closeMenu();
      saveOffline();
    } else if (btn === el.menuHomes) {
      closeMenu();
      settings.set('large');
    }
  }
  function bindMenu() {
    const btn = el.settingsBtn;
    const itemAt = (x, y) => { const t = document.elementFromPoint(x, y); return t && t.closest('#menu button'); };
    let press = null; // {id, x, y, wasOpen, dragged}
    btn.addEventListener('pointerdown', (e) => {
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, wasOpen: menuOpen, dragged: false };
      try { btn.setPointerCapture(e.pointerId); } catch {}
      btn.classList.add('pressed');
      if (!menuOpen) openMenu();             // opens on touch-down, like iOS
    });
    btn.addEventListener('pointermove', (e) => {
      if (!press || e.pointerId !== press.id) return;
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) press.dragged = true;
      const it = itemAt(e.clientX, e.clientY);
      el.menu.querySelectorAll('.hl').forEach((b) => { if (b !== it) b.classList.remove('hl'); });
      if (it && !it.classList.contains('hl')) { it.classList.add('hl'); haptic(5); }
    });
    const release = (e) => {
      if (!press || e.pointerId !== press.id) return;
      btn.classList.remove('pressed');
      const it = itemAt(e.clientX, e.clientY);
      if (press.dragged && it) menuAction(it);                    // press-drag-release onto an option
      else if (!press.dragged && press.wasOpen) closeMenu();      // tapping the button again closes it
      el.menu.querySelectorAll('.hl').forEach((b) => b.classList.remove('hl'));
      press = null;
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', (e) => { btn.classList.remove('pressed'); press = null; });
    btn.addEventListener('click', (e) => { if (e.detail === 0) (menuOpen ? closeMenu() : openMenu()); }); // keyboard
    el.menuCatcher.addEventListener('pointerdown', (e) => { e.preventDefault(); closeMenu(); });
    for (const b of el.menu.querySelectorAll('button')) b.addEventListener('click', () => menuAction(b));
  }

  // ---------- segmented control: one big touch target, thumb follows the finger (like iOS) ----------
  const SEG_ORDER = ['liquor', 'club', 'bar', 'home'];
  function selectMode(mode) {
    if (!MODES[mode]) return;
    if (S.mode !== mode) {
      S.mode = mode; S.pinned = null; S.custom = null;
      localStorage.setItem(LS('mode'), S.mode);
      haptic(8);
      render.mode();          // paint the new state immediately…
      recompute();            // …then do the work
    } else {
      render.mode();
    }
  }
  function bindSegmented() {
    const seg = el.seg, btns = [...seg.querySelectorAll('button')];
    const indexAt = (x) => {
      const r = seg.getBoundingClientRect();
      return clamp(Math.floor((x - r.left) / (r.width / btns.length)), 0, btns.length - 1);
    };
    const show = (i) => { seg.dataset.pos = String(i); btns.forEach((b, j) => b.classList.toggle('pressed', j === i)); };
    const clear = () => btns.forEach((b) => b.classList.remove('pressed'));
    let pid = null;
    seg.addEventListener('pointerdown', (e) => {
      pid = e.pointerId;
      try { seg.setPointerCapture(pid); } catch {}
      show(indexAt(e.clientX));
      e.preventDefault();
    });
    seg.addEventListener('pointermove', (e) => { if (e.pointerId === pid) show(indexAt(e.clientX)); });
    seg.addEventListener('pointerup', (e) => {
      if (e.pointerId !== pid) return;
      pid = null; clear();
      selectMode(SEG_ORDER[indexAt(e.clientX)]);
    });
    seg.addEventListener('pointercancel', () => { pid = null; clear(); render.mode(); });
    // keyboard / assistive tech still activate the individual buttons
    btns.forEach((b) => b.addEventListener('click', (e) => { if (e.detail === 0) selectMode(b.dataset.mode); }));
  }

  // ---------- start-up ----------
  // iOS asks for "Motion & Orientation" access, and a home-screen app forgets the grant when it's closed.
  // We remember that you said yes (localStorage) and quietly ask again on your first tap after each launch;
  // iOS answers at once without a dialog when the grant still holds. Until the compass is live, a chip offers it on every view.
  async function requestMotion(quiet) {
    if (!needsMotionPermission()) { attachOrientation(); return; }
    let r = null;
    try { r = await DeviceOrientationEvent.requestPermission(); } catch { r = null; }   // null: no tap to ask from
    if (r === 'granted') { localStorage.setItem(LS('motion'), '1'); S.motionDenied = false; }
    else if (r === 'denied') { S.motionDenied = true; localStorage.removeItem(LS('motion')); }
    // Listen regardless: harmless if the browser sends nothing, and some
    // browsers expose requestPermission but deliver events without it.
    attachOrientation();
    if (!quiet || r) motionChip();
    render.all();
  }
  const compassLive = () => S.headingAt && performance.now() - S.headingAt < 3000;
  function motionChip() {
    const show = S.started && needsMotionPermission() && !compassLive() && !new URLSearchParams(location.search).has('heading');
    el.motionChip.hidden = !show;
    if (!show) return;
    el.motionChip.classList.toggle('denied', !!S.motionDenied);
    setText(el.motionText, S.motionDenied
      ? (navigator.standalone ? 'Compass blocked. Remove and re-add the app to the Home Screen to allow it.'
                              : 'Compass blocked. Allow it in Settings › Apps › Safari › Motion & Orientation Access.')
      : 'Compass is off');
  }
  // first tap after launch (must be a real activation: touchend / click, not pointerdown)
  function armMotionOnTap() {
    if (!needsMotionPermission()) return;
    const once = () => {
      document.removeEventListener('touchend', once, true);
      document.removeEventListener('click', once, true);
      if (!compassLive()) requestMotion(true);
    };
    document.addEventListener('touchend', once, true);
    document.addEventListener('click', once, true);
  }

  function start() {
    // iOS: the permission request must be the first thing in the tap handler
    const motion = requestMotion();
    armMotionOnTap();
    S.started = true;
    localStorage.setItem(LS('started'), '1');
    el.overlay.hidden = true;
    startGeo();
    requestWakeLock();
    motion.then(() => setTimeout(() => render.all(), 1500));
  }

  let wakeLock = null;
  async function requestWakeLock() {
    try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch {}
  }

  function bind() {
    el.start.addEventListener('click', start);
    el.motionBtn.addEventListener('click', (e) => { e.stopPropagation(); requestMotion(); });
    setInterval(motionChip, 1500);
    setTimeout(motionChip, 2500);
    bindSegmented();
    el.listBtn.addEventListener('click', () => { S.listMax = 25; recompute(); nearby.set('medium'); });
    bindMenu();
    el.gVoice.setAttribute('aria-pressed', String(voice.on));
    el.gVoice.addEventListener('click', () => {
      voice.set(!voice.on);
      voice.unlock();
      toast(voice.on ? 'Voice guidance on' : 'Voice guidance off');
      if (voice.on) voice.say('Voice guidance on');
    });
    el.gView.addEventListener('pointerdown', () => voice.unlock(), { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (menuOpen) closeMenu(); else if (settings.state && homesMode === 'edit') { H.editing = null; homesPage('browse'); } else if (pinSheet.state) pinSheet.set(null); else if (settings.state) settings.set(null); else if (nearby.state) nearby.set(null);
    });
    el.autoBtn.addEventListener('click', () => { S.pinned = null; S.custom = null; nearby.set(null); recompute(); });
    el.gRecenter.addEventListener('click', () => game.recenter());
    for (const b of document.querySelectorAll('.g-travel button')) {
      b.addEventListener('click', () => {
        S.travel = b.dataset.travel;
        localStorage.setItem(LS('travel'), S.travel);
        haptic(8);
        game.sync();
      });
    }
    el.homeSearch.addEventListener('input', () => homeSearch(false));
    el.homeSearch.addEventListener('focus', () => { el.homeCancel.hidden = false; if (settings.state !== 'large') settings.set('large'); });
    el.homeSearch.addEventListener('blur', () => { if (!el.homeSearch.value) el.homeCancel.hidden = true; });
    el.homeSearch.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); homeSearch(true); el.homeSearch.blur(); } });
    el.homeClear.addEventListener('click', () => { el.homeSearch.value = ''; homeSearch(false); el.homeSearch.focus(); });
    el.homeCancel.addEventListener('click', () => { el.homeSearch.value = ''; el.homeSearch.blur(); homesPage('browse'); el.homeCancel.hidden = true; });
    const useHere = () => {
      if (!S.pos) { toast('Waiting for your location…'); return; }
      openHomeEditor({ lat: S.pos.lat, lon: S.pos.lon, addr: '' });
    };
    el.homeHere.addEventListener('click', useHere);
    el.homeHere.addEventListener('keydown', (e) => { if (e.key === 'Enter') useHere(); });
    el.homesBack.addEventListener('click', () => { H.editing = null; homesPage(el.homeSearch.value.trim() ? 'find' : 'browse'); });
    el.homeSave.addEventListener('click', saveHomeEdit);
    el.homeName.addEventListener('input', markChip);
    el.homeName.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); el.homeName.blur(); } });
    el.nameChips.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      el.homeName.value = b.textContent; markChip();
    });
    el.homeDelete.addEventListener('click', () => {
      const e = H.editing; if (!e || !e.id) return;
      if (el.homeDelete.dataset.armed !== '1') {          // tap twice to delete: no accidental losses
        el.homeDelete.dataset.armed = '1'; el.homeDelete.textContent = `Tap again to delete “${e.name}”`;
        setTimeout(() => { el.homeDelete.dataset.armed = ''; el.homeDelete.textContent = 'Delete Home'; }, 3000);
        return;
      }
      el.homeDelete.dataset.armed = ''; el.homeDelete.textContent = 'Delete Home';
      removeMine(e.id, 'home');
      H.editing = null;
      homesPage('browse');
      toast('Home deleted');
    });
    el.pinGo.addEventListener('click', () => {
      const p = S.pin; if (!p) return;
      S.custom = { id: 'pin', lat: p.lat, lon: p.lon, name: 'Dropped Pin', addr: `${dms(p.lat, 'N', 'S')} ${dms(p.lon, 'E', 'W')}`, hours: '', src: 'pin' };
      S.pinned = null;
      pinSheet.set(null);
      recompute();
    });
    el.pinHomeForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const p = S.pin; if (!p) return;
      addHome(el.pinHomeName.value, p.lat, p.lon, '');
      pinSheet.set(null);
    });

    el.hapticsToggle.checked = S.haptics;
    el.hapticsToggle.addEventListener('change', () => {
      S.haptics = el.hapticsToggle.checked;
      localStorage.setItem(LS('haptics'), S.haptics ? '1' : '0');
      if (S.haptics) haptic(10);
    });
    el.coords.addEventListener('click', () => { if (S.pos) window.open(mapsLink(S.pos.lat, S.pos.lon, 'My Location', false), '_blank', 'noopener'); });
    el.addForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const name = el.addName.value.trim();
      if (!name || !S.pos) return;
      const p = { id: 'u' + Date.now(), lat: +S.pos.lat.toFixed(6), lon: +S.pos.lon.toFixed(6), name, addr: '', hours: '', src: 'mine' };
      const list = mine(S.mode); list.push(p);
      localStorage.setItem(LS(`mine:${S.mode}`), JSON.stringify(list));
      addPlace(S.mode, p);
      el.addName.value = '';
      recompute();
    });

    document.addEventListener('visibilitychange', () => { if (!document.hidden && S.started) { requestWakeLock(); recompute(); } });
    window.addEventListener('online', recompute);
    // keep text readouts fresh (heading-dependent bits + staleness)
    setInterval(() => { render.target(); if (nearby.state) render.list(); }, 1000);
    window.addEventListener('resize', () => {
      if (nearby.state) nearby.set(nearby.state);
      if (settings.state) settings.set(settings.state);
      game.resize();
    });
  }

  // ---------- landscape = minimap (a phone on its side in a car mount) ----------
  const miniMQ = matchMedia('(orientation: landscape) and (max-height: 540px)');
  let viewBeforeMini = null;
  function applyLandscape() {
    const on = miniMQ.matches;
    el.body.classList.toggle('mini', on);
    if (on) {
      if (S.view !== 'game') { viewBeforeMini = S.view; setView('game', true); }
      closeMenu();
      requestWakeLock();
    } else if (viewBeforeMini) {
      const v = viewBeforeMini; viewBeforeMini = null;
      setView(v, true);
    }
    game.setMini(on);
    game.resize();
  }

  async function init() {
    buildDial();
    bind();
    setView(S.view);
    applyLandscape();
    miniMQ.addEventListener ? miniMQ.addEventListener('change', applyLandscape) : miniMQ.addListener(applyLandscape);
    loadSaved();
    render.all();
    requestAnimationFrame(frame);
    await loadBundle();
    recompute();

    // Returning users: start straight away where the platform allows it.
    let geoGranted = false;
    try { geoGranted = (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted'; } catch {}
    const returning = localStorage.getItem(LS('started')) === '1';
    if (new URLSearchParams(location.search).has('at')) geoGranted = true;
    if (returning && (geoGranted || isIOS)) {
      S.started = true;
      startGeo();
      requestWakeLock();
      // On iOS events flow only if an earlier grant still holds; otherwise the hint shows a button.
      attachOrientation();
      armMotionOnTap();
      // try right away too: harmless if iOS wants a tap first
      if (localStorage.getItem(LS('motion')) === '1') requestMotion(true);
      render.all();
    } else {
      el.overlay.hidden = false;
      if (isIOS && !navigator.standalone) {
        el.startNote.textContent = 'Tip: tap Share → “Add to Home Screen” to install it like an app.';
      }
    }
  }

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    const hadController = !!navigator.serviceWorker.controller;
    const reg = navigator.serviceWorker.register('sw.js').catch(() => null);
    // An installed app left open (iOS resumes it without reloading) would never look for a
    // new version, so check whenever it comes back to the foreground, and hourly while open.
    let lastCheck = Date.now();
    const checkForUpdate = async () => {
      if (Date.now() - lastCheck < 60e3) return;
      lastCheck = Date.now();
      try { (await reg)?.update(); } catch {}
    };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });
    setInterval(checkForUpdate, 3600e3);
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded || !hadController) return; // first install: nothing to refresh
      reloaded = true;
      location.reload();
    });
  }

  init();
})();
