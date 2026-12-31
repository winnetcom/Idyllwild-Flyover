#!/usr/bin/env python3
"""Bake named trail label candidates into public/terrain/road-labels.json.

Merges with existing road labels (does not re-fetch roads). Trail ranks use
2–4 so declutter / near-camera logic in flyover.ts treats them like roads.
"""

from __future__ import annotations

import json
import math
import ssl
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
META_PATH = ROOT / "public" / "terrain" / "meta.json"
OUT_PATH = ROOT / "public" / "terrain" / "road-labels.json"

OVERPASS_URLS = (
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
)

# Prefer familiar names / fix OSM spelling variants for the HUD.
DISPLAY_NAME = {
    "Devil's Slide Trail": "Devils Slide Trail",
    "Wellman Cienaga Trail": "Wellman's Cienaga Trail",
    "Wellmans Cienaga Trail": "Wellman's Cienaga Trail",
}

# Important summit approaches get rank 2 (visible farther); others 3–4.
RANK_BY_NAME = {
    "Devils Slide Trail": 2,
    "Wellman's Cienaga Trail": 2,
    "Peak Trail": 2,
    "Deer Springs Trail": 2,
    "Marion Mountain Trail": 2,
    "Seven Pines Trail": 2,
    "Pacific Crest Trail": 2,
    "Round Valley Trail": 2,
    "High Trail": 2,
    "Skyline Trail": 3,
    "Old Peak Trail": 3,
    "Willow Creek Trail": 3,
    "Tamarack Valley Trail": 3,
    "Desert View Trail": 4,
    "Discovery Nature Trail": 4,
}

STEP = {2: 280, 3: 220, 4: 160}


def display_name(name: str) -> str:
    return DISPLAY_NAME.get(name, name)


def overpass_query(south: float, west: float, north: float, east: float) -> str:
    bbox = f"{south},{west},{north},{east}"
    return f"""
[out:json][timeout:180];
(
  way["highway"~"path|footway|bridleway|track"]["name"]({bbox});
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
                        "User-Agent": "IdyllwildFlyover/1.0 (bake-trail-labels)",
                        "Content-Type": "application/x-www-form-urlencoded",
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=240, context=ctx) as resp:
                    return json.loads(resp.read().decode("utf-8"))
            except Exception as ex:  # noqa: BLE001
                last = ex
                print(" retry", attempt, ex, flush=True)
                time.sleep(4 * (attempt + 1))
    raise SystemExit(f"overpass failed: {last}")


def bake_trail_labels(data: dict, meta: dict) -> list[dict]:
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

    for el in data.get("elements", []):
        if el.get("type") != "way":
            continue
        tags = el.get("tags") or {}
        raw_name = (tags.get("name") or "").strip()
        if not raw_name:
            continue
        name = display_name(raw_name)
        rank = RANK_BY_NAME.get(name, 4)
        step = STEP.get(rank, 160)
        geom = el.get("geometry") or []
        pts: list[tuple[float, float] | None] = []
        for g in geom:
            x, z = to_xz(float(g["lat"]), float(g["lon"]))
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
                key = (name, round(x / 50), round(z / 50))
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
                    key = (name, round(x / 50), round(z / 50))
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
            and math.hypot(prev["x"] - row["x"], prev["z"] - row["z"]) < 120
            for prev in out[-16:]
        ):
            continue
        out.append(row)
    return out


def main() -> None:
    meta = json.loads(META_PATH.read_text())
    existing = json.loads(OUT_PATH.read_text()) if OUT_PATH.exists() else {"labels": []}
    road_labels = [
        row
        for row in existing.get("labels", [])
        if not (
            isinstance(row, dict)
            and isinstance(row.get("name"), str)
            and (
                row["name"].endswith(" Trail")
                or row["name"] == "Pacific Crest Trail"
                or row["name"] in RANK_BY_NAME
            )
        )
    ]
    data = fetch_overpass(
        overpass_query(meta["south"], meta["west"], meta["north"], meta["east"])
    )
    trail_labels = bake_trail_labels(data, meta)
    merged = road_labels + trail_labels
    merged.sort(key=lambda row: (row["rank"], row["name"], row["x"], row["z"]))
    payload = {
        "source": "OpenStreetMap (ODbL)",
        "labels": merged,
    }
    OUT_PATH.write_text(json.dumps(payload, separators=(",", ":")))
    print(
        "wrote",
        OUT_PATH,
        "road",
        len(road_labels),
        "trail",
        len(trail_labels),
        "total",
        len(merged),
        "bytes",
        OUT_PATH.stat().st_size,
        flush=True,
    )


if __name__ == "__main__":
    main()
