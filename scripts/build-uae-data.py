#!/usr/bin/env python3
"""Build data/uae.json — the bundled UAE dataset (liquor stores, nightclubs, bars).

  python3 scripts/build-uae-data.py            # download fresh data per emirate, then build
  python3 scripts/build-uae-data.py --offline  # rebuild from scripts/raw/*.json

Every candidate goes through: automatic rules (below) -> hand fixes in scripts/curation.json
-> de-duplication. scripts/curation-report.txt lists the fate of every candidate and why.
Dropped ids are shipped as "exclude" so the app's live lookups can't add them back.
Data © OpenStreetMap contributors, ODbL.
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
            k = norm(rec[2])
            dup = next((r for r in out[cat] if k and norm(r[2]) == k and dist(r, rec) < 250
                        or k and (k in norm(r[2]) or norm(r[2]) in k) and min(len(k), len(norm(r[2]))) >= 5 and dist(r, rec) < 80), None)
            if dup:
                if not dup[4] and rec[4]:
                    dup[4] = rec[4]  # keep the opening hours from whichever copy has them
                exclude.add(oid)
                log.append(f"DUP     {label} — same place as {dup[5]} ({dup[2]})")
                continue
            out[cat].append(rec)
            log.append(f"{cat.upper():<7} {label} — {why}")
    out["exclude"] = sorted(exclude)
    out["generated"] = time.strftime("%Y-%m-%d")
    out["attribution"] = "© OpenStreetMap contributors (ODbL)"
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    REPORT.write_text("\n".join(sorted(log)) + "\n")
    print({k: len(v) for k, v in out.items() if isinstance(v, list)}, "->", OUT)


if __name__ == "__main__":
    main()
