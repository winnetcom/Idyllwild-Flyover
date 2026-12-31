#!/usr/bin/env python3
"""Re-bake trail polylines from OSM into public/terrain/routes.json.

Keeps roads / bridges / trailsWide structure: only replaces `trails` and
`trailsWide` for the current meta.json bbox. Uses Overpass with fallbacks.
"""

from __future__ import annotations

import json
import math
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
META_PATH = ROOT / "public" / "terrain" / "meta.json"
ROUTES_PATH = ROOT / "public" / "terrain" / "routes.json"

OVERPASS_URLS = (
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
)

# Wider fire roads / main approaches rendered thicker in flyover.ts.
WIDE_NAMES = {
    "deer springs trail",
    "devils slide trail",
    "devil's slide trail",
    "marion mountain trail",
    "seven pines trail",
    "pacific crest trail",
    "wellman's cienaga trail",
    "wellman cienaga trail",
    "peak trail",
    "high trail",
    "round valley trail",
    "skyline trail",
}


def overpass_query(south: float, west: float, north: float, east: float) -> str:
    bbox = f"{south},{west},{north},{east}"
    return f"""
[out:json][timeout:240];
(
  way["highway"="path"]({bbox});
  way["highway"="footway"]({bbox});
  way["highway"="bridleway"]({bbox});
  way["highway"="track"]["tracktype"~"grade[2345]"]({bbox});
  way["highway"="track"]["name"]({bbox});
);
out body geom;
""".strip()


def fetch_overpass(query: str) -> dict:
    ctx = ssl.create_default_context()
    body = urllib.parse.urlencode({"data": query}).encode("utf-8")
    last: Exception | None = None
    for base in OVERPASS_URLS:
        for attempt in range(4):
            try:
                print("fetch", base, "attempt", attempt + 1, flush=True)
                req = urllib.request.Request(
                    base,
                    data=body,
                    headers={
                        "User-Agent": "IdyllwildFlyover/1.0 (bake-trails)",
                        "Content-Type": "application/x-www-form-urlencoded",
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=300, context=ctx) as resp:
                    return json.loads(resp.read().decode("utf-8"))
            except Exception as ex:  # noqa: BLE001
                last = ex
                print(" retry", attempt, ex, flush=True)
                time.sleep(5 * (attempt + 1))
    raise SystemExit(f"overpass failed: {last}")


def q(v: float) -> float:
    return round(v, 1)


def simplify(pts: list[dict], min_dist: float = 4.0) -> list[dict]:
    if len(pts) < 2:
        return []
    out = [pts[0]]
    for p in pts[1:]:
        dx = p["x"] - out[-1]["x"]
        dz = p["z"] - out[-1]["z"]
        if dx * dx + dz * dz >= min_dist * min_dist:
            out.append(p)
    if len(out) < 2 and len(pts) >= 2:
        return [pts[0], pts[-1]]
    return out if len(out) >= 2 else []


def bake(data: dict, meta: dict) -> tuple[list, list]:
    lat0 = meta["lat0"]
    lon0 = meta["lon0"]
    m_per_lat = meta["mPerLat"]
    m_per_lon = meta["mPerLon"]
    x_min, x_max = meta["xMin"], meta["xMax"]
    z_min, z_max = meta["zMin"], meta["zMax"]
    pad = 30.0

    def to_xz(lat: float, lon: float) -> tuple[float, float]:
        return q((lat0 - lat) * m_per_lat), q((lon0 - lon) * m_per_lon)

    trails: list[list[dict]] = []
    trails_wide: list[list[dict]] = []
    seen: set[int] = set()

    for el in data.get("elements", []):
        if el.get("type") != "way":
            continue
        wid = int(el["id"])
        if wid in seen:
            continue
        seen.add(wid)
        tags = el.get("tags") or {}
        highway = tags.get("highway")
        if highway not in ("path", "footway", "bridleway", "track"):
            continue
        name = (tags.get("name") or "").strip()
        geom = el.get("geometry") or []
        if len(geom) < 2:
            continue
        pts: list[dict] = []
        for g in geom:
            x, z = to_xz(float(g["lat"]), float(g["lon"]))
            if x < x_min - pad or x > x_max + pad or z < z_min - pad or z > z_max + pad:
                if len(pts) >= 2:
                    line = simplify(pts)
                    if line:
                        if name.lower() in WIDE_NAMES:
                            trails_wide.append(line)
                        else:
                            trails.append(line)
                pts = []
                continue
            # Clamp soft-outside points onto the pad edge so ribbons reach the rim.
            x = min(x_max + pad, max(x_min - pad, x))
            z = min(z_max + pad, max(z_min - pad, z))
            pts.append({"x": x, "z": z})
        if len(pts) >= 2:
            line = simplify(pts)
            if line:
                if name.lower() in WIDE_NAMES:
                    trails_wide.append(line)
                else:
                    trails.append(line)

    # Prefer longer wide trails first (flyover.ts styles first two differently).
    trails_wide.sort(key=lambda line: -sum(
        math.hypot(line[i]["x"] - line[i - 1]["x"], line[i]["z"] - line[i - 1]["z"])
        for i in range(1, len(line))
    ))
    return trails, trails_wide


def main() -> None:
    meta = json.loads(META_PATH.read_text())
    routes = json.loads(ROUTES_PATH.read_text())
    query = overpass_query(meta["south"], meta["west"], meta["north"], meta["east"])
    data = fetch_overpass(query)
    trails, trails_wide = bake(data, meta)
    routes["trails"] = trails
    routes["trailsWide"] = trails_wide
    ROUTES_PATH.write_text(json.dumps(routes, separators=(",", ":")))
    print(
        "wrote",
        ROUTES_PATH,
        "trails",
        len(trails),
        "trailsWide",
        len(trails_wide),
        "bytes",
        ROUTES_PATH.stat().st_size,
        flush=True,
    )


if __name__ == "__main__":
    main()
