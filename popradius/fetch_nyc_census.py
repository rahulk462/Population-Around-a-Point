"""2020 Census population for NYC mode: every populated census block in the
five boroughs as a point (its official interior point) with its 2020
Decennial Census count (POP20, the P.L. 94-171 redistricting total).

Writes site/nyc/census2020.json:
  {"source": ..., "total": N, "pts": [lon, lat, pop, lon, lat, pop, ...]}

NYC mode sums the blocks whose point falls inside a circle, shape or NYC
boundary, so the 2020 count can be shown next to the GHS-POP estimate.

Source: US Census Bureau, TIGER/Line 2020 tabulation blocks for New York
State (the .dbf holds POP20 and INTPTLAT20/INTPTLON20).

    python -m popradius.fetch_nyc_census [--zip tl_2020_36_tabblock20.zip]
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


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--zip", type=Path, help="a downloaded copy of the TIGER zip")
    args = ap.parse_args(argv)
    if args.zip:
        zpath = args.zip
    else:
        zpath = Path(tempfile.mkdtemp()) / "tabblock20.zip"
        subprocess.run(["curl", "-4", "-fsSL", "--retry", "3", "-o", str(zpath), URL], check=True)
    with zipfile.ZipFile(zpath) as z:
        dbf = z.read(next(n for n in z.namelist() if n.endswith(".dbf")))
    pts, total, blocks = [], 0, 0
    for r in read_dbf(dbf):
        if r["COUNTYFP20"] not in NYC_COUNTIES:
            continue
        pop = int(r["POP20"] or 0)
        if pop <= 0:
            continue
        pts += [round(float(r["INTPTLON20"]), 5), round(float(r["INTPTLAT20"]), 5), pop]
        total += pop
        blocks += 1
    out = {
        "source": "US Census Bureau, 2020 Census (P.L. 94-171) block populations, TIGER/Line 2020 tabulation blocks",
        "url": "https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.2020.html",
        "blocks": blocks,
        "total": total,
        "pts": pts,
    }
    OUT.write_text(json.dumps(out, separators=(",", ":")))
    print(f"{blocks} populated blocks, {total:,} people -> {OUT} ({OUT.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
