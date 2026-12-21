"""Jobs by census block for NYC mode, from the Census Bureau's LEHD
Origin-Destination Employment Statistics (LODES 8, Workplace Area
Characteristics: all jobs, JT00).

Every NYC census block with at least one job becomes a point (the block's
official interior point from TIGER/Line 2020, the block geography LODES 8
uses) with its job count, split by monthly earnings and by industry group.

Writes site/nyc/jobs.json:
  {"year": Y, "total": N, "stride": 13, "cols": [...], "groups": [...],
   "pts": [lon, lat, jobs, low, mid, high, g1 .. g7, ...]}

NYC mode sums the blocks whose point is inside a circle, shape, district or
travel-time area, the same way it sums 2020 Census residents.

LODES counts jobs covered by unemployment insurance plus federal civilian
jobs, at the employer's reported worksite.  It leaves out the self-employed,
and some large employers report every worker at one office, so a block can
hold tens of thousands of jobs (NYC mode flags such blocks).

    python -m popradius.fetch_nyc_jobs [--year 2024] [--wac ny_wac.csv.gz] [--zip tl_2020_36_tabblock20.zip]
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import subprocess
import tempfile
import zipfile
from pathlib import Path

from popradius.fetch_nyc_census import NYC_COUNTIES, URL as TIGER_URL, read_dbf

LODES = "https://lehd.ces.census.gov/data/lodes/LODES8/ny/wac/ny_wac_S000_JT00_{year}.csv.gz"
OUT = Path(__file__).resolve().parent.parent / "site" / "nyc" / "jobs.json"

# Broad industry groups from the 20 NAICS sectors (CNS01..CNS20).
GROUPS = [
    ("Offices: finance, tech, media, professional", [9, 10, 11, 12, 13, 14]),
    ("Health care and social assistance", [16]),
    ("Education", [15]),
    ("Shops, restaurants and hotels", [7, 18]),
    ("Construction, factories, warehouses and transport", [1, 2, 3, 4, 5, 6, 8]),
    ("Government (public administration)", [20]),
    ("Arts, recreation and other services", [17, 19]),
]
EARNINGS = ["$1,250 a month or less", "$1,251 to $3,333 a month", "more than $3,333 a month"]


def fetch(url: str, dest: Path) -> Path:
    subprocess.run(["curl", "-4", "-fsSL", "--retry", "3", "-o", str(dest), url], check=True)
    return dest


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--year", type=int, default=2024)
    ap.add_argument("--wac", type=Path, help="a downloaded copy of the LODES WAC file")
    ap.add_argument("--zip", type=Path, help="a downloaded copy of the TIGER 2020 block zip")
    args = ap.parse_args(argv)
    tmp = Path(tempfile.mkdtemp())
    wac = args.wac or fetch(LODES.format(year=args.year), tmp / "wac.csv.gz")
    zpath = args.zip or fetch(TIGER_URL, tmp / "tabblock20.zip")

    jobs = {}
    with gzip.open(wac, "rt", newline="") as f:
        for r in csv.DictReader(f):
            g = r["w_geocode"]
            if g[2:5] not in NYC_COUNTIES:
                continue
            row = [int(r["C000"]), int(r["CE01"]), int(r["CE02"]), int(r["CE03"])]
            row += [sum(int(r[f"CNS{c:02d}"]) for c in cs) for _, cs in GROUPS]
            jobs[g] = row

    with zipfile.ZipFile(zpath) as z:
        dbf = z.read(next(n for n in z.namelist() if n.endswith(".dbf")))
    where = {}
    for r in read_dbf(dbf):
        if r["COUNTYFP20"] in NYC_COUNTIES and r["GEOID20"] in jobs:
            where[r["GEOID20"]] = (round(float(r["INTPTLON20"]), 5), round(float(r["INTPTLAT20"]), 5))

    pts, total, missing = [], 0, 0
    for g, row in sorted(jobs.items()):
        if g not in where:
            missing += row[0]
            continue
        pts += [*where[g], *row]
        total += row[0]
    out = {
        "source": f"US Census Bureau, LEHD Origin-Destination Employment Statistics (LODES 8), Workplace Area Characteristics, all jobs (JT00), {args.year}",
        "url": "https://lehd.ces.census.gov/data/#lodes",
        "file": LODES.format(year=args.year),
        "year": args.year,
        "blocks": len(where),
        "total": total,
        "stride": 6 + len(GROUPS),
        "cols": ["lon", "lat", "jobs", "earn_low", "earn_mid", "earn_high", *[f"group_{i + 1}" for i in range(len(GROUPS))]],
        "earnings": EARNINGS,
        "groups": [name for name, _ in GROUPS],
        "pts": pts,
    }
    assert out["stride"] == len(out["cols"])
    OUT.write_text(json.dumps(out, separators=(",", ":")))
    print(f"{len(where)} blocks with jobs, {total:,} jobs ({missing:,} on blocks not found) -> {OUT} ({OUT.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
