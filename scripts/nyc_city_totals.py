"""Citywide counts for NYC mode's per-person rates that NYC Open Data is too
slow to answer live (over a minute each).  Writes site/nyc/city_totals.json.

    python scripts/nyc_city_totals.py
"""
import datetime as dt
import json
import subprocess
import urllib.parse
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "site" / "nyc" / "city_totals.json"
year_ago = (dt.date.today() - dt.timedelta(days=365)).isoformat()
QUERIES = {
    # Open class C (immediately hazardous) HPD violations.
    "hpd_class_c": ("wvxf-dwi5", {"$select": "count(*) as n", "$where": "violationstatus = 'Open' AND class = 'C'"}),
    # Rodent inspections that found rats in the last 12 months.
    "rodent_rats": ("p937-wjvj", {"$select": "count(*) as n", "$where": f"inspection_date > '{year_ago}' AND result like '%Rat Activity%'"}),
}


def main() -> None:
    out = {"as_of": dt.date.today().isoformat()}
    for key, (ds, params) in QUERIES.items():
        url = f"https://data.cityofnewyork.us/resource/{ds}.json?{urllib.parse.urlencode(params)}"
        for attempt in range(3):
            r = subprocess.run(["curl", "-fsS", "-m", "600", url], capture_output=True, text=True)
            if r.returncode == 0:
                break
        r.check_returncode()
        out[key] = int(json.loads(r.stdout)[0]["n"])
        print(key, out[key])
    OUT.write_text(json.dumps(out) + "\n")


if __name__ == "__main__":
    main()
