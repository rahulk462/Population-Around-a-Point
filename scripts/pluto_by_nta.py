"""PLUTO totals per 2020 NTA (via 2020 census tracts), for the satellite vs
Census comparison: derived/pluto_by_nta.json.

    python scripts/pluto_by_nta.py
"""
import json
import urllib.parse
import urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "derived" / "pluto_by_nta.json"


def soql(dataset, **params):
    q = urllib.parse.urlencode({f"${k}": v for k, v in params.items()})
    with urllib.request.urlopen(f"https://data.cityofnewyork.us/resource/{dataset}.json?{q}", timeout=300) as r:
        return json.load(r)


tracts = {r["boroct2020"]: r["nta2020"] for r in soql("63ge-mke6", select="boroct2020,nta2020", limit=10000)}
lots = soql("64uk-42ks", select="bct2020, sum(unitsres) as u, sum(bldgarea) as b, sum(resarea) as r, count(*) as n",
            group="bct2020", limit=10000)
new = {r.get("bct2020"): int(float(r.get("u") or 0)) for r in soql(
    "64uk-42ks", select="bct2020, sum(unitsres) as u", where="yearbuilt >= 2010", group="bct2020", limit=10000)}
out = {}
for r in lots:
    nta = tracts.get(r.get("bct2020"))
    if not nta:
        continue
    o = out.setdefault(nta, {"units": 0, "bldgarea": 0, "resarea": 0, "lots": 0})
    o["units"] += int(float(r.get("u") or 0))
    o["bldgarea"] += int(float(r.get("b") or 0))
    o["resarea"] += int(float(r.get("r") or 0))
    o["lots"] += int(r.get("n") or 0)
    o["units_since_2010"] = o.get("units_since_2010", 0) + new.get(r.get("bct2020"), 0)
OUT.parent.mkdir(exist_ok=True)
OUT.write_text(json.dumps(out, indent=0))
print(len(out), "NTAs")
