"""The subway (and Staten Island Railway) as a small graph, for NYC mode's
"jobs within a subway trip" estimate.

From MTA's static GTFS feed (weekday schedule) it keeps:
  - stations: [name, lon, lat] for every parent station;
  - routes: [short name, colour];
  - edges: [from station, to station, route, seconds], the median scheduled
    time between consecutive stops of the route on weekday trips;
  - waits: [station, route, seconds], half the average gap between trains of
    that route at that station, 7 to 10 AM on weekdays (both directions);
  - transfers: [from station, to station, seconds], MTA's minimum transfer
    times (a station to itself is the time to change platforms).

Writes site/nyc/subway.json.

    python -m popradius.fetch_nyc_subway [--zip gtfs_subway.zip]
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import statistics
import subprocess
import tempfile
import zipfile
from collections import defaultdict
from pathlib import Path

URL = "https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip"
OUT = Path(__file__).resolve().parent.parent / "site" / "nyc" / "subway.json"
AM = (7 * 3600, 10 * 3600)


def secs(t: str) -> int:
    h, m, s = t.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def rows(z: zipfile.ZipFile, name: str):
    with z.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, "utf-8-sig"))


def build(zpath: Path) -> dict:
    z = zipfile.ZipFile(zpath)
    parent, stations, index = {}, [], {}
    for r in rows(z, "stops.txt"):
        if r["location_type"] == "1":
            index[r["stop_id"]] = len(stations)
            stations.append([r["stop_name"], round(float(r["stop_lon"]), 5), round(float(r["stop_lat"]), 5)])
    for r in rows(z, "stops.txt"):
        if r["location_type"] != "1":
            parent[r["stop_id"]] = index[r["parent_station"] or r["stop_id"]]
    routes, route_ix = [], {}
    for r in rows(z, "routes.txt"):
        route_ix[r["route_id"]] = len(routes)
        routes.append([r["route_short_name"] or r["route_id"], f"#{r['route_color'] or '808183'}"])
    trips = {r["trip_id"]: route_ix[r["route_id"]] for r in rows(z, "trips.txt") if r["service_id"] == "Weekday"}

    by_trip = defaultdict(list)
    for r in rows(z, "stop_times.txt"):
        if r["trip_id"] in trips:
            by_trip[r["trip_id"]].append((int(r["stop_sequence"]), parent[r["stop_id"]], secs(r["arrival_time"]), secs(r["departure_time"])))
    hops = defaultdict(list)
    calls = defaultdict(int)  # (station, route) -> trains calling 7-10 AM, both directions
    for trip, st in by_trip.items():
        route = trips[trip]
        st.sort()
        for (_, a, _, dep), (_, b, arr, _) in zip(st, st[1:]):
            if a != b:
                hops[(a, b, route)].append(max(30, arr - dep))
        for _, s, _, dep in st:
            if AM[0] <= dep < AM[1]:
                calls[(s, route)] += 1
    edges = [[a, b, r, int(statistics.median(v))] for (a, b, r), v in sorted(hops.items())]
    served = {(a, r) for a, _, r, _ in edges} | {(b, r) for _, b, r, _ in edges}
    span = AM[1] - AM[0]
    waits = []
    for s, r in sorted(served):
        n = calls.get((s, r), 0)
        # Trains each way in 3 hours -> average gap; wait half of it.  A route
        # that does not run in the morning peak gets a 15-minute wait.
        gap = span / (n / 2) if n >= 2 else 1800
        waits.append([s, r, int(min(gap / 2, 900))])
    transfers = []
    for r in rows(z, "transfers.txt"):
        a, b = index.get(r["from_stop_id"]), index.get(r["to_stop_id"])
        if a is not None and b is not None:
            transfers.append([a, b, int(r["min_transfer_time"] or 180)])
    return {
        "source": "MTA New York City Transit, static GTFS (subway and Staten Island Railway), weekday schedule",
        "url": URL,
        "feed_date": next(rows(z, "feed_info.txt")).get("feed_start_date", ""),
        "stations": stations, "routes": routes, "edges": edges, "waits": waits, "transfers": transfers,
    }


def main(argv=None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--zip", type=Path, help="a downloaded copy of gtfs_subway.zip")
    args = ap.parse_args(argv)
    zpath = args.zip
    if not zpath:
        zpath = Path(tempfile.mkdtemp()) / "gtfs_subway.zip"
        subprocess.run(["curl", "-4", "-fsSL", "--retry", "3", "-o", str(zpath), URL], check=True)
    out = build(zpath)
    OUT.write_text(json.dumps(out, separators=(",", ":")))
    print(f"{len(out['stations'])} stations, {len(out['edges'])} edges, {len(out['transfers'])} transfers -> {OUT} ({OUT.stat().st_size / 1e3:.0f} KB)")


if __name__ == "__main__":
    main()
