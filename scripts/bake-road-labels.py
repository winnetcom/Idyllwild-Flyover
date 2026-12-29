#!/usr/bin/env python3
"""Bake static road-name label candidates from OSM into public/terrain/road-labels.json.

Uses the same world transform as the flyover:
  x = (lat0 - lat) * mPerLat
  z = (lon0 - lon) * mPerLon

Fetches named (or ref-only) highway ways for the terrain bbox via the OSM map API.
Does not modify routes.json.
"""

from __future__ import annotations

import json
import math
import ssl
import time
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
META_PATH = ROOT / "public" / "terrain" / "meta.json"
OUT_PATH = ROOT / "public" / "terrain" / "road-labels.json"

HW_OK = {"primary", "secondary", "tertiary", "unclassified", "residential", "service"}
RANK = {
    "primary": 0,
    "secondary": 1,
    "tertiary": 2,
    "unclassified": 3,
    "residential": 4,
    "service": 5,
}
# Spacing between candidate labels along each way (meters), by rank.
STEP = [240, 220, 170, 150, 120, 110]

# Prefer the familiar route number over the long OSM name / bare ref.
DISPLAY_NAME = {
    "Banning-Idyllwild Panoramic Highway": "Highway 243",
    "CA 243": "Highway 243",
}


def display_name(name: str) -> str:
    return DISPLAY_NAME.get(name, name)


def fetch_ways(south: float, west: float, north: float, east: float) -> list[dict]:
    nx, ny = 3, 3
    lats = [south + (north - south) * i / ny for i in range(ny + 1)]
    lons = [west + (east - west) * i / nx for i in range(nx + 1)]
    ctx = ssl.create_default_context()
    ways: dict[str, dict] = {}
    for iy in range(ny):
        for ix in range(nx):
            s, n = lats[iy], lats[iy + 1]
            w, e = lons[ix], lons[ix + 1]
            url = f"https://api.openstreetmap.org/api/0.6/map?bbox={w},{s},{e},{n}"
            print("fetch", url, flush=True)
            data = None
            for attempt in range(4):
                try:
                    req = urllib.request.Request(
                        url, headers={"User-Agent": "IdyllwildFlyover/1.0 (bake-road-labels)"}
                    )
                    with urllib.request.urlopen(req, timeout=120, context=ctx) as resp:
                        data = resp.read()
                    break
                except Exception as ex:  # noqa: BLE001 — retry transient OSM errors
                    print(" retry", attempt, ex, flush=True)
                    time.sleep(3 * (attempt + 1))
            if data is None:
                raise SystemExit(f"failed tile {url}")
            root = ET.fromstring(data)
            nodes = {
                node.attrib["id"]: (float(node.attrib["lat"]), float(node.attrib["lon"]))
                for node in root.findall("node")
            }
            for way in root.findall("way"):
                tags = {t.attrib["k"]: t.attrib["v"] for t in way.findall("tag")}
                highway = tags.get("highway")
                if highway not in HW_OK:
                    continue
                if highway == "service" and tags.get("service") == "driveway":
                    continue
                name = tags.get("name") or tags.get("ref")
                if not name:
                    continue
                name = display_name(name)
                geom = [
                    nodes[nd.attrib["ref"]]
                    for nd in way.findall("nd")
                    if nd.attrib["ref"] in nodes
                ]
                if len(geom) < 2:
                    continue
                wid = way.attrib["id"]
                if wid not in ways:
                    ways[wid] = {
                        "id": int(wid),
                        "name": name,
                        "highway": highway,
                        "geom": geom,
                    }
            print("  ways so far", len(ways), flush=True)
            time.sleep(1.0)
    return list(ways.values())


def bake(ways: list[dict], meta: dict) -> list[dict]:
    lat0 = meta["lat0"]
    lon0 = meta["lon0"]
    m_per_lat = meta["mPerLat"]
    m_per_lon = meta["mPerLon"]
    x_min, x_max = meta["xMin"], meta["xMax"]
    z_min, z_max = meta["zMin"], meta["zMax"]

    def to_xz(lat: float, lon: float) -> tuple[float, float]:
        return (lat0 - lat) * m_per_lat, (lon0 - lon) * m_per_lon

    labels: list[dict] = []
    seen: set[tuple] = set()

    for way in ways:
        rank = RANK[way["highway"]]
        step = STEP[rank]
        name = display_name(way["name"])
        pts: list[tuple[float, float] | None] = []
        for lat, lon in way["geom"]:
            x, z = to_xz(lat, lon)
            if x < x_min - 50 or x > x_max + 50 or z < z_min - 50 or z > z_max + 50:
                pts.append(None)
            else:
                pts.append((x, z))

        acc = 0.0
        last: tuple[float, float] | None = None
        placed = False
        for point in pts:
            if point is None:
                last = None
                acc = 0.0
                continue
            if last is None:
                last = point
                continue
            dx = point[0] - last[0]
            dz = point[1] - last[1]
            seg = math.hypot(dx, dz)
            if seg < 1e-3:
                last = point
                continue
            while acc + seg >= step:
                t = (step - acc) / seg
                x = last[0] + dx * t
                z = last[1] + dz * t
                key = (name, round(x / 40), round(z / 40))
                if key not in seen and x_min <= x <= x_max and z_min <= z <= z_max:
                    seen.add(key)
                    labels.append(
                        {"name": name, "rank": rank, "x": round(x, 1), "z": round(z, 1)}
                    )
                    placed = True
                last = (x, z)
                dx = point[0] - last[0]
                dz = point[1] - last[1]
                seg = math.hypot(dx, dz)
                acc = 0.0
                if seg < 1e-3:
                    break
            acc += seg
            last = point

        if not placed:
            valid = [p for p in pts if p is not None]
            if len(valid) >= 2:
                x, z = valid[len(valid) // 2]
                if x_min <= x <= x_max and z_min <= z <= z_max:
                    key = (name, round(x / 40), round(z / 40))
                    if key not in seen:
                        seen.add(key)
                        labels.append(
                            {"name": name, "rank": rank, "x": round(x, 1), "z": round(z, 1)}
                        )

    labels.sort(key=lambda row: (row["rank"], row["name"], row["x"], row["z"]))
    out: list[dict] = []
    for row in labels:
        if any(
            prev["name"] == row["name"]
            and math.hypot(prev["x"] - row["x"], prev["z"] - row["z"]) < 90
            for prev in out[-12:]
        ):
            continue
        out.append(row)
    return out


def main() -> None:
    meta = json.loads(META_PATH.read_text())
    ways = fetch_ways(meta["south"], meta["west"], meta["north"], meta["east"])
    labels = bake(ways, meta)
    payload = {
        "source": "OpenStreetMap (ODbL)",
        "labels": labels,
    }
    OUT_PATH.write_text(json.dumps(payload, separators=(",", ":")))
    print("wrote", OUT_PATH, "candidates", len(labels), "bytes", OUT_PATH.stat().st_size)


if __name__ == "__main__":
    main()
