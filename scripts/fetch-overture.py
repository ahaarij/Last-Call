#!/usr/bin/env python3
"""Download nightlife and liquor candidates in the UAE from Overture Maps -> scripts/raw/overture.json

  pip install duckdb            # once (a virtualenv is fine)
  python3 scripts/fetch-overture.py [release]     # e.g. 2026-12-16.0; default: the latest

Overture Maps (https://overturemaps.org) publishes open places data (CDLA-Permissive-2.0) built from Meta, Microsoft,
Foursquare and others. It knows many clubs, hotel bars and liquor stores that OpenStreetMap lacks. This script only
selects candidates and records which emirate each lies in; scripts/build-uae-data.py decides what's kept.
"""
import json, sys, time, urllib.request
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "scripts" / "raw" / "overture.json"

CATS = [  # Overture taxonomy names worth a look
    "dance_club", "nightlife_venue", "night_club", "cabaret", "dance_hall",
    "bar", "pub", "cocktail_bar", "sports_bar", "hotel_bar", "irish_pub", "wine_bar", "gastropub", "beach_bar", "speakeasy",
    "beer_bar", "tapas_bar", "karaoke_venue", "beer_garden", "brewery", "whiskey_bar", "lounge", "piano_bar", "jazz_and_blues",
    "champagne_bar", "rooftop_bar", "dive_bar", "tiki_bar", "brewpub",
    "liquor_store", "beer_wine_spirits_store", "wine_store", "beer_store",
]
BRANDS = r"\bMMI\b|african\s*(\+|&|and)\s*eastern|barracuda|hamra cellar|le clos|high spirits|spinneys liquor"


def latest():
    with urllib.request.urlopen("https://stac.overturemaps.org/catalog.json", timeout=30) as r:
        return json.load(r)["latest"]


def main():
    rel = sys.argv[1] if len(sys.argv) > 1 else latest()
    t0 = time.time()
    con = duckdb.connect()
    con.execute("INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial; SET s3_region='us-west-2';")
    base = f"s3://overturemaps-us-west-2/release/{rel}"
    con.execute(f"""CREATE TABLE em AS SELECT region, geometry AS g FROM read_parquet('{base}/theme=divisions/type=division_area/*', hive_partitioning=1)
                    WHERE country = 'AE' AND subtype = 'region' AND is_land""")
    cats = "', '".join(CATS)
    rows = con.execute(f"""
      WITH p AS (
        SELECT id, names."primary" AS name, taxonomy."primary" AS cat, taxonomy.alternates AS alts, confidence AS conf, operating_status AS status,
               (bbox.ymin + bbox.ymax) / 2 AS lat, (bbox.xmin + bbox.xmax) / 2 AS lon, addresses[1].freeform AS addr
        FROM read_parquet('{base}/theme=places/type=place/*', hive_partitioning=1)
        WHERE bbox.xmin BETWEEN 51.4 AND 56.5 AND bbox.ymin BETWEEN 22.5 AND 26.3
          AND (taxonomy."primary" IN ('{cats}') OR list_has_any(taxonomy.alternates, ['{cats}'])
               OR regexp_matches(names."primary", '{BRANDS}', 'i')))
      SELECT p.*,
             (SELECT region FROM em WHERE ST_Contains(em.g, ST_Point(p.lon, p.lat)) LIMIT 1) AS em,
             (SELECT region FROM em ORDER BY ST_Distance(em.g, ST_Point(p.lon, p.lat)) LIMIT 1) AS near,
             (SELECT min(ST_Distance(em.g, ST_Point(p.lon, p.lat))) FROM em) AS off_deg
      FROM p""").fetchall()
    cols = ["id", "name", "cat", "alts", "conf", "status", "lat", "lon", "addr", "em", "near", "off_deg"]
    out = []
    for r in rows:
        o = dict(zip(cols, r))
        o["lat"], o["lon"], o["conf"] = round(o["lat"], 6), round(o["lon"], 6), round(o["conf"] or 0, 3)
        o["off_m"] = round((o.pop("off_deg") or 0) * 111000)   # how far outside the UAE (0 = inside)
        if not o["em"] and o["off_m"] <= 1500:
            o["em"] = o["near"]                                  # piers, beach clubs, coastal jitter
        o.pop("near")
        if o["em"]:
            out.append(o)
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps({"release": rel, "fetched": time.strftime("%Y-%m-%d"), "places": out}, ensure_ascii=False, indent=0))
    print(f"{len(out)} candidates inside the UAE from Overture {rel} ({len(rows) - len(out)} outside) in {time.time() - t0:.0f}s -> {OUT}")


if __name__ == "__main__":
    main()
