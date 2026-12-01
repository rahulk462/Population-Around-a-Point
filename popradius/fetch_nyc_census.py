"""2020 Census population for NYC mode: every populated census block in the
five boroughs as a point (its official interior point) with its 2020
Decennial Census count (POP20, the P.L. 94-171 redistricting total).

Writes site/nyc/census2020.json:
  {"source": ..., "total": N, "stride": 4, "pts": [lon, lat, pop, kids, ...]}
where kids is the population under 18 (P1 total minus P3 18-and-over, from
the P.L. 94-171 redistricting file).

NYC mode sums the blocks whose point falls inside a circle, shape or NYC
boundary, so the 2020 count can be shown next to the GHS-POP estimate.

Source: US Census Bureau, TIGER/Line 2020 tabulation blocks for New York
State (the .dbf holds POP20 and INTPTLAT20/INTPTLON20).

    python -m popradius.fetch_nyc_census [--zip tl_2020_36_tabblock20.zip] [--pl ny2020.pl.zip]
"""
from __future__ import annotations

import argparse
import json
import struct
import subprocess
import tempfile
import zipfile
from pathlib import Path

URL = "https://www2.census.gov/geo/tiger/TIGER2020/TABBLOCK20/tl_2020_36_tabblock20.zip"
PL_URL = ("https://www2.census.gov/programs-surveys/decennial/2020/data/"
          "01-Redistricting_File--PL_94-171/New_York/ny2020.pl.zip")
NYC_COUNTIES = {"005", "047", "061", "081", "085"}  # Bronx, Kings, New York, Queens, Richmond
OUT = Path(__file__).resolve().parent.parent / "site" / "nyc" / "census2020.json"


def read_dbf(data: bytes):
    """Yield records of a dBASE III file as dicts of stripped strings."""
    n, header_len, rec_len = struct.unpack("<IHH", data[4:12])
    fields, pos = [], 32
    while data[pos] != 0x0D:
        name = data[pos:pos + 11].split(b"\0", 1)[0].decode("ascii")
        fields.append((name, data[pos + 16]))
        pos += 32
    for i in range(n):
        off = header_len + i * rec_len
        if data[off:off + 1] == b"*":
            continue
        rec, p = {}, off + 1
        for name, length in fields:
            rec[name] = data[p:p + length].decode("latin-1").strip()
            p += length
        yield rec


def adults_by_block(pl_zip: Path) -> dict:
    """18-and-over population (P3_001) per block GEOID in NYC's counties."""
    blocks = {}
    with zipfile.ZipFile(pl_zip) as z:
        with z.open("nygeo2020.pl") as f:
            for line in f:
                c = line.decode("latin-1").split("|")
                if c[2] == "750" and c[14] in NYC_COUNTIES:
                    blocks[c[7]] = c[9]  # LOGRECNO -> 15-digit block code
        out = {}
        with z.open("ny000022020.pl") as f:
            for line in f:
                c = line.decode("latin-1").split("|")
                code = blocks.get(c[4])
                if code:
                    out[code] = int(c[5])
    return out


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--zip", type=Path, help="a downloaded copy of the TIGER zip")
    ap.add_argument("--pl", type=Path, help="a downloaded copy of ny2020.pl.zip")
    args = ap.parse_args(argv)
    if args.zip:
        zpath = args.zip
    else:
        zpath = Path(tempfile.mkdtemp()) / "tabblock20.zip"
        subprocess.run(["curl", "-4", "-fsSL", "--retry", "3", "-o", str(zpath), URL], check=True)
    pl = args.pl
    if not pl:
        pl = zpath.parent / "ny2020.pl.zip"
        subprocess.run(["curl", "-4", "-fsSL", "--retry", "3", "-o", str(pl), PL_URL], check=True)
    adults = adults_by_block(pl)
    with zipfile.ZipFile(zpath) as z:
        dbf = z.read(next(n for n in z.namelist() if n.endswith(".dbf")))
    pts, total, blocks, kids_total = [], 0, 0, 0
    for r in read_dbf(dbf):
        if r["COUNTYFP20"] not in NYC_COUNTIES:
            continue
        pop = int(r["POP20"] or 0)
        if pop <= 0:
            continue
        kids = max(0, pop - adults.get(r["GEOID20"], pop))
        pts += [round(float(r["INTPTLON20"]), 5), round(float(r["INTPTLAT20"]), 5), pop, kids]
        kids_total += kids
        total += pop
        blocks += 1
    out = {
        "source": "US Census Bureau, 2020 Census (P.L. 94-171) block populations, TIGER/Line 2020 tabulation blocks",
        "url": "https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.2020.html",
        "blocks": blocks,
        "total": total,
        "kids": kids_total,
        "stride": 4,
        "pts": pts,
    }
    OUT.write_text(json.dumps(out, separators=(",", ":")))
    print(f"{blocks} populated blocks, {total:,} people, {kids_total:,} under 18 -> {OUT} ({OUT.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
