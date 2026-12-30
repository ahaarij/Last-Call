#!/usr/bin/env python3
"""Build data/uae.json — the bundled UAE dataset (liquor stores, nightclubs, bars).

  python3 scripts/build-uae-data.py            # download fresh data per emirate, then build
  python3 scripts/build-uae-data.py --offline  # rebuild from scripts/raw/*.json

Every candidate goes through: automatic rules (below) -> hand fixes in scripts/curation.json
-> de-duplication. scripts/curation-report.txt lists the fate of every candidate and why.
Dropped ids are shipped as "exclude" so the app's live lookups can't add them back.

Sources, in order of trust:
  1. OpenStreetMap (Overpass, per emirate)                    -> scripts/raw/AE-*.json
  2. hand-added places from official lists (curation.json "add", e.g. Spinneys Liquor branches)
  3. Overture Maps places (Meta, Microsoft, Foursquare… merged) -> scripts/raw/overture.json, made by fetch-overture.py
A place found by several sources is kept once, under the most trusted one.
Data © OpenStreetMap contributors (ODbL); Overture Maps Foundation (CDLA-Permissive-2.0).
"""
import json, math, re, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "scripts" / "raw"
OUT = ROOT / "data" / "uae.json"
REPORT = ROOT / "scripts" / "curation-report.txt"
CUR = json.loads((ROOT / "scripts" / "curation.json").read_text())

EMIRATES = {"AE-AZ": "Abu Dhabi", "AE-DU": "Dubai", "AE-SH": "Sharjah", "AE-AJ": "Ajman",
            "AE-UQ": "Umm Al Quwain", "AE-RK": "Ras Al Khaimah", "AE-FU": "Fujairah"}
DRY = {"AE-SH"}  # Sharjah bans alcohol: anything there is a mapping error
ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter",
             "https://overpass.private.coffee/api/interpreter"]

def query(code):
    return f'''[out:json][timeout:170];area["ISO3166-2"="{code}"]->.a;(
 nwr["shop"~"^(alcohol|wine|liquor|spirits|beverages)$"](area.a);
 nwr["shop"]["name"~"MMI|African|Le Clos|liquor|spirit|cellar|wine|beer",i](area.a);
 nwr["amenity"~"^(bar|pub|nightclub|biergarten)$"](area.a);
 nwr["club"="night"](area.a);
 nwr["amenity"~"^(restaurant|cafe)$"]["bar"="yes"](area.a);
 nwr["drink:beer"~"^(yes|served)$"](area.a);
 nwr["drink:wine"~"^(yes|served)$"](area.a););
out center tags;'''

# ---- automatic rules (mirrored in app.js so live results obey them too) ----
LIQUOR_BRANDS = re.compile(
    r"\bMMI\b|african\s*(\+|&|and)\s*e(a)?st|high\s*spirit|barracuda|le\s*clos|eurostar|"
    r"gr[ae]y\s*mac?k[ie]n?zi|cellar|liquor|liqour|spirits|wine\s*(shop|store|cellar)|cheers|spinneys\s*liquor",
    re.I)
JUNK = re.compile(  # names that are never a place to buy or drink alcohol
    r"\bsmok(e|ers?|ing)\b|tobacco|vape|shisha|sheesha|hookah|juice|lassi|karak|\btea\b|coffee|"
    r"saloon|salon|barber|snack|bakery|duty\s*free|tax\s*free|immigration|swimming|"
    r"office|school|masjid|mosque|clinic|pharmacy", re.I)
POOL = re.compile(r"pool\s*(bar|deck)|poolbar", re.I)  # hotel pool bars: daytime, guests only

# ---- Overture rules: its categories are broad ("lounge" is usually shisha, "dance_club" includes dance schools) ----
OV_CLUB = {"dance_club", "nightlife_venue", "night_club", "cabaret", "dance_hall"}
OV_LIQUOR = {"liquor_store", "beer_wine_spirits_store", "wine_store", "beer_store"}
OV_SHOPISH = {"", None, "grocery_store", "supermarket", "convenience_store", "shopping", "beverage_supplier", "food_and_drink", "retail",
              "commercial_industrial", "wholesale_store", "discount_store", "specialty_store", "store"}
OV_BARLIKE = {"bar", "pub", "cocktail_bar", "sports_bar", "hotel_bar", "irish_pub", "wine_bar", "gastropub", "beach_bar", "speakeasy",
              "beer_bar", "beer_garden", "brewery", "whiskey_bar", "piano_bar", "jazz_and_blues", "champagne_bar", "rooftop_bar",
              "dive_bar", "tiki_bar", "brewpub", "tapas_bar", "karaoke_venue"}
OV_JUNK = re.compile(  # on top of JUNK
    r"airport|business\s*class|first\s*class|concourse|terminal|marhaba|ahlan|lounge\s*key|priority\s*pass|parking|\bgym\b|fitness|"
    r"academy|dance\s*(studio|school|class|cent(er|re)|fitness)|salsa\s*class|zumba|ballet|\bkids?\b|family|majlis|caf[eé]\b|"
    r"leisure\s*group|\bevents?\b|management|\bl\.?l\.?c\b|trading|services|company|club\s*house|clubhouse|"
    r"\bgolf\s*club\b|sports?\s*club|cricket|football|members|residence|\btower\b|building|car\s*wash|restaurant\s*&?\s*cafe", re.I)
GENERIC = re.compile(r"^(the\s+)?(home|bar|pub|lounge|club|night\s*club|nightclub|disco|karaoke|party)"
                     r"([\s,.-]+(dubai|abu\s*dhabi|uae|ajman|ras\s*al\s*khaimah|fujairah))*$", re.I)
HOTEL = re.compile(r"hotel|resort|marriott|hilton|hyatt|sheraton|radisson|novotel|ibis|rotana|m[oö]venpick|intercontinental|"
                   r"holiday\s*inn|crowne|ritz|four\s*seasons|\bw\s|jumeirah|address|vida|rove|premier\s*inn|fairmont|sofitel|"
                   r"pullman|millennium|kempinski|shangri|ramada|wyndham|grand\s*excelsior|habtoor|atlantis|raffles|anantara|"
                   r"westin|le\s*m[eé]ridien|swiss[oô]tel|mercure|courtyard|doubletree|bristol|landmark|citymax|copthorne|"
                   r"armani|palazzo|st\.?\s*regis|edition|bulgari|one\s*&?\s*only|waldorf|conrad|canopy|curio|aloft|centro", re.I)
DRINKY = re.compile(r"\bbar\b|\bpub\b|night\s*club|nightclub|\bclub\b|disco|sky|rooftop|cocktail|wine|whisk|champagne|"
                    r"jazz|piano|tavern|brew|beer|speakeasy|karaoke|cabaret|lounge\s*&\s*bar", re.I)


def fetch():
    RAW.mkdir(exist_ok=True)
    for code in EMIRATES:
        for attempt in range(15):
            url = ENDPOINTS[attempt % len(ENDPOINTS)]
            r = subprocess.run(["curl", "-s", "-m", "180", "-A", "liquor-compass-builder/1.0",
                                "--data-urlencode", "data=" + query(code), url], capture_output=True)
            try:
                j = json.loads(r.stdout)
                if "error" in j.get("remark", "").lower():
                    raise ValueError(j["remark"])
                (RAW / f"{code}.json").write_text(json.dumps(j))
                print(code, len(j["elements"]), "from", url)
                break
            except Exception as e:  # noqa: BLE001
                print("  retry", code, url, str(e)[:60])
                time.sleep(8)
        else:
            sys.exit(f"could not download {code}")


def name_of(t):
    return (t.get("name:en") or t.get("brand:en") or t.get("name") or t.get("brand") or "").strip()


def classify(t):
    """-> (category or None, reason)"""
    shop, amenity, name = t.get("shop"), t.get("amenity"), name_of(t)
    every = " ".join(filter(None, [t.get("name:en"), t.get("name"), t.get("brand"), t.get("operator")]))
    if JUNK.search(every):
        return None, "name says it isn't an alcohol venue: " + JUNK.search(every).group(0)
    if POOL.search(every):
        return None, "hotel pool bar — daytime, hotel guests only"
    if t.get("disused") or t.get("disused:amenity") or t.get("disused:shop"):
        return None, "closed"
    if shop in ("alcohol", "wine", "liquor", "spirits"):
        return "liquor", "shop=" + shop
    if shop and LIQUOR_BRANDS.search(every):
        return "liquor", "known liquor chain"
    if shop:
        return None, f"shop={shop} with no liquor brand"
    if not name:
        return None, "no name — can't tell what it is"
    if amenity == "nightclub" or t.get("club") == "night":
        return "club", "amenity=nightclub"
    if amenity in ("bar", "pub", "biergarten"):
        return "bar", "amenity=" + amenity
    if amenity in ("restaurant", "cafe") and t.get("bar") == "yes":
        if "coffee" in t.get("cuisine", ""):
            return None, "coffee shop"
        return "bar", "restaurant with a bar"
    return None, "only serves drinks with food"


def classify_overture(o):
    """-> (category or None, reason) for one Overture place"""
    name, cat, alts = (o.get("name") or "").strip(), o.get("cat") or "", set(o.get("alts") or [])
    addr = o.get("addr") or ""
    if not name or GENERIC.match(name):
        return None, "no real name"
    if o.get("status") in ("permanently_closed", "temporarily_closed"):
        return None, "closed"
    j = JUNK.search(name) or OV_JUNK.search(name)
    if j:
        return None, "name says it isn't an alcohol venue: " + j.group(0)
    if POOL.search(name):
        return None, "hotel pool bar — daytime, hotel guests only"
    signal = bool(DRINKY.search(name) or HOTEL.search(name + " " + addr) or alts & (OV_BARLIKE | OV_CLUB))
    if o["conf"] < 0.3:
        return None, f"too unsure it exists (confidence {o['conf']})"
    if o["conf"] < 0.45 and not signal:
        return None, f"unsure (confidence {o['conf']}) and nothing says it serves alcohol"
    if re.search(r"spinney'?s", name, re.I):
        return None, "Spinneys: only the official liquor branches count (curation.json 'add')"
    if cat in OV_LIQUOR or alts & OV_LIQUOR:
        return "liquor", "liquor store (Overture: " + cat + ")"
    if LIQUOR_BRANDS.search(name):
        # a liquor brand's name on a shop; not on a dive centre, gallery, dentist or licence office that shares it
        if re.search(r"licen[cs]e|dental|clinic|diving|marine|fishing|resort|hotel|gallery|restaurant|seafood", name, re.I) \
                or cat not in OV_SHOPISH:
            return None, f"shares a liquor brand's name but isn't a shop (Overture: {cat or 'none'})"
        return "liquor", "known liquor chain (Overture: " + (cat or "none") + ")"
    if cat in OV_CLUB or re.search(r"night\s*club|nightclub|\bdisco", name, re.I):
        return "club", "nightclub (Overture: " + cat + ")"
    if cat == "lounge" and not signal:
        return None, "lounge with no sign of alcohol (most UAE lounges are shisha lounges)"
    if cat in OV_BARLIKE or cat == "lounge" or alts & OV_BARLIKE:
        return "bar", "bar (Overture: " + cat + ")"
    return None, "not a bar, club or liquor store (Overture: " + cat + ")"


def address(t, emirate):
    street = " ".join(filter(None, [t.get("addr:housenumber"), t.get("addr:street")]))
    parts = [p for p in [t.get("addr:place") or t.get("addr:suburb"), street, t.get("addr:city")] if p]
    if not any(emirate.lower() in p.lower() for p in parts):
        parts.append(emirate)
    return ", ".join(parts)


def dist(a, b):
    k = math.pi / 180
    return math.hypot((b[1] - a[1]) * k * math.cos((a[0] + b[0]) / 2 * k), (b[0] - a[0]) * k) * 6371000


def norm(n):
    n = n.lower().replace("&", "and").replace("+", "and")
    n = re.sub(r"\b(the|dubai|abu dhabi|bar|pub|club|lounge)\b", "", n)
    return re.sub(r"[^a-z0-9\u0600-\u06ff]", "", n)


def find_dup(out, rec):
    """the same place already kept (in any category): same name nearby, one name inside the other close by,
    or practically the same spot with a shared word"""
    k = norm(rec[2])
    words = {w for w in re.findall(r"[a-z]{4,}", rec[2].lower()) if w not in ("dubai", "abu", "dhabi", "hotel", "lounge", "club", "restaurant")}
    for cat in ("liquor", "club", "bar"):
        for r in out[cat]:
            d = dist(r, rec)
            if d > 250:
                continue
            if d < 50 and "Liquor store" in (r[2], rec[2]):   # an unnamed mapped shop and a named listing: one shop
                if r[2] == "Liquor store":
                    r[2] = rec[2]
                return r
            k2 = norm(r[2])
            if k and k == k2:
                return r
            if k and k2 and (k in k2 or k2 in k) and min(len(k), len(k2)) >= 5 and d < 120:
                return r
            if k and k2 and (k in k2 or k2 in k) and d < 20:   # "MMI" and "MMI Armada" at the same door
                return r
            if d < 30 and words & set(re.findall(r"[a-z]{4,}", r[2].lower())):
                return r
    return None


def main():
    if "--offline" not in sys.argv:
        fetch()
    out = {"liquor": [], "club": [], "bar": []}
    log, exclude, seen = [], set(), set()
    for code, emirate in EMIRATES.items():
        for e in json.loads((RAW / f"{code}.json").read_text())["elements"]:
            oid = e["type"][0] + str(e["id"])
            if oid in seen:
                continue
            seen.add(oid)
            t = e.get("tags", {})
            lat = e.get("lat", e.get("center", {}).get("lat"))
            lon = e.get("lon", e.get("center", {}).get("lon"))
            cat, why = classify(t)
            name = name_of(t)
            if oid in CUR["exclude"]:
                cat, why = None, "hand-checked: " + CUR["exclude"][oid]
            elif oid in CUR["reclassify"]:
                cat, rename, note = CUR["reclassify"][oid]
                name, why = rename or name, "hand-checked: " + note
            elif code in DRY and cat:
                cat, why = None, "Sharjah is a dry emirate — alcohol venues there don't exist"
            if lat is None:
                cat, why = None, "no location"
            label = f"{oid:<14} {emirate:<15} {name or '(no name)'}"
            if not cat:
                exclude.add(oid)
                log.append(f"DROP    {label} — {why}")
                continue
            rec = [round(lat, 6), round(lon, 6), name or "Liquor store", address(t, emirate),
                   t.get("opening_hours", ""), oid]
            dup = find_dup(out, rec)
            if dup:
                if not dup[4] and rec[4]:
                    dup[4] = rec[4]  # keep the opening hours from whichever copy has them
                exclude.add(oid)
                log.append(f"DUP     {label} — same place as {dup[5]} ({dup[2]})")
                continue
            out[cat].append(rec)
            log.append(f"{cat.upper():<7} {label} — {why}")

    # 2. official lists: they correct the name, position and hours of a mapped branch, or add a missing one
    for a in CUR.get("add", []):
        rec = [a["lat"], a["lon"], a["name"], a["addr"], a.get("hours", ""), a["id"]]
        near = next((r for r in out[a["cat"]] if a.get("match") and re.search(a["match"], r[2], re.I) and dist(r, rec) < 400), None)
        if near:
            log.append(f"FIXED   {near[5]:<14} {near[2]} -> {a['name']} ({round(dist(near, rec))} m) — {a['source']}")
            near[0:5] = rec[0:5]
        else:
            out[a["cat"]].append(rec)
            log.append(f"{a['cat'].upper():<7} {a['id']:<14} {a['name']} — added from {a['source']}")

    # 3. Overture Maps: fills the gaps
    ov = json.loads((RAW / "overture.json").read_text()) if (RAW / "overture.json").exists() else {"places": []}
    for o in ov["places"]:
        emirate = EMIRATES.get(o["em"], "")
        oid = "o" + o["id"][:20]
        cat, why = classify_overture(o)
        if o["em"] in DRY and cat:
            cat, why = None, "Sharjah is a dry emirate — alcohol venues there don't exist"
        if oid in CUR["exclude"]:
            cat, why = None, "hand-checked: " + CUR["exclude"][oid]
        elif oid in CUR["reclassify"]:
            cat, rename, note = CUR["reclassify"][oid]
            o["name"], why = rename or o["name"], "hand-checked: " + note
        label = f"{oid:<22} {emirate:<15} {o['name'] or '(no name)'}"
        if not cat:
            log.append(f"DROP    {label} — {why}")
            continue
        addr = (o.get("addr") or "").replace("\n", ", ").strip(" ,")
        if emirate.lower() not in addr.lower():
            addr = ", ".join(filter(None, [addr, emirate]))
        rec = [o["lat"], o["lon"], o["name"].strip(), addr, "", oid]
        dup = find_dup(out, rec)
        if dup:
            if dup[3] in ("", emirate) and len(addr) > len(dup[3]):
                dup[3] = addr  # OSM often has no street address; Overture usually does
            log.append(f"DUP     {label} — same place as {dup[5]} ({dup[2]})")
            continue
        out[cat].append(rec)
        log.append(f"{cat.upper():<7} {label} — {why}")

    out["exclude"] = sorted(exclude)
    out["generated"] = time.strftime("%Y-%m-%d")
    out["attribution"] = "© OpenStreetMap contributors (ODbL); Overture Maps Foundation (CDLA-Permissive-2.0)"
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    REPORT.write_text("\n".join(sorted(log)) + "\n")
    print({k: len(v) for k, v in out.items() if isinstance(v, list)}, "->", OUT)


if __name__ == "__main__":
    main()
