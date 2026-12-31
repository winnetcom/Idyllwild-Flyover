#!/usr/bin/env python3
"""Bake OSM parking lots + driveways/aisles/service into public/terrain/paving.json.

Uses the same world transform as the flyover:
  x = (lat0 - lat) * mPerLat
  z = (lon0 - lon) * mPerLon

Fetches via Overpass (kumi.systems fallback). Quantizes to 1 decimal meter.
"""

from __future__ import annotations

import json
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
META_PATH = ROOT / "public" / "terrain" / "meta.json"
OUT_PATH = ROOT / "public" / "terrain" / "paving.json"

OVERPASS_URLS = (
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
)


def overpass_query(south: float, west: float, north: float, east: float) -> str:
    bbox = f"{south},{west},{north},{east}"
    return f"""
[out:json][timeout:180];
(
  way["amenity"="parking"]({bbox});
  way["highway"="service"]["service"="driveway"]({bbox});
  way["highway"="service"]["service"="parking_aisle"]({bbox});
  way["highway"="service"][!"service"]({bbox});
);
out body;
>;
out skel qt;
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
                        "User-Agent": "IdyllwildFlyover/1.0 (bake-paving)",
                        "Content-Type": "application/x-www-form-urlencoded",
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=240, context=ctx) as resp:
                    return json.loads(resp.read().decode("utf-8"))
            except Exception as ex:  # noqa: BLE001 — retry transient Overpass errors
                last = ex
                print(" retry", attempt, ex, flush=True)
                time.sleep(4 * (attempt + 1))
    raise SystemExit(f"overpass failed: {last}")


def q(v: float) -> float:
    return round(v, 1)


def simplify_ring(pts: list[tuple[float, float]], min_dist: float = 1.2) -> list[list[float]]:
    """Drop near-duplicates after quantization; keep closed rings closed."""
    if len(pts) < 2:
        return []
    out: list[list[float]] = []
    for x, z in pts:
        if not out:
            out.append([x, z])
            continue
        dx = x - out[-1][0]
        dz = z - out[-1][1]
        if dx * dx + dz * dz >= min_dist * min_dist:
            out.append([x, z])
    if len(out) >= 2:
        dx = out[0][0] - out[-1][0]
        dz = out[0][1] - out[-1][1]
        if dx * dx + dz * dz < min_dist * min_dist:
            out[-1] = [out[0][0], out[0][1]]
        elif out[0] != out[-1]:
            # leave open polylines open; rings closed below for parking
            pass
    return out


def close_ring(pts: list[list[float]]) -> list[list[float]]:
    if len(pts) < 3:
        return []
    if pts[0] != pts[-1]:
        pts = pts + [pts[0][:]]
    # Drop the closing duplicate for storage — renderer closes.
    return pts[:-1] if len(pts) > 3 else pts[:-1]


def bake(data: dict, meta: dict) -> dict:
    lat0 = meta["lat0"]
    lon0 = meta["lon0"]
    m_per_lat = meta["mPerLat"]
    m_per_lon = meta["mPerLon"]
    x_min, x_max = meta["xMin"], meta["xMax"]
    z_min, z_max = meta["zMin"], meta["zMax"]
    pad = 40.0

    def to_xz(lat: float, lon: float) -> tuple[float, float]:
        return q((lat0 - lat) * m_per_lat), q((lon0 - lon) * m_per_lon)

    def in_tile(x: float, z: float) -> bool:
        return x_min - pad <= x <= x_max + pad and z_min - pad <= z <= z_max + pad

    nodes: dict[int, tuple[float, float]] = {}
    ways: list[dict] = []
    for el in data.get("elements", []):
        if el.get("type") == "node":
            nodes[el["id"]] = (float(el["lat"]), float(el["lon"]))
        elif el.get("type") == "way":
            ways.append(el)

    parking: list[list[list[float]]] = []
    driveways: list[list[list[float]]] = []
    aisles: list[list[list[float]]] = []
    service: list[list[list[float]]] = []
    seen: set[int] = set()

    for way in ways:
        wid = int(way["id"])
        if wid in seen:
            continue
        tags = way.get("tags") or {}
        nds = way.get("nodes") or []
        geom: list[tuple[float, float]] = []
        for nid in nds:
            ll = nodes.get(nid)
            if ll is None:
                continue
            x, z = to_xz(ll[0], ll[1])
            if in_tile(x, z):
                geom.append((x, z))
            else:
                # Keep span continuity for polylines that clip the tile.
                geom.append((x, z))
        if len(geom) < 2:
            continue

        if tags.get("amenity") == "parking":
            ring = close_ring(simplify_ring(geom, 2.0))
            if len(ring) >= 3:
                # Require at least one vertex inside the tile core.
                if any(x_min <= p[0] <= x_max and z_min <= p[1] <= z_max for p in ring):
                    seen.add(wid)
                    parking.append(ring)
            continue

        if tags.get("highway") != "service":
            continue

        svc = tags.get("service")
        line = simplify_ring(geom, 1.5)
        # Polylines stay open.
        if len(line) >= 2 and line[0] == line[-1] and len(line) > 2:
            line = line[:-1]
        if len(line) < 2:
            continue
        if not any(x_min <= p[0] <= x_max and z_min <= p[1] <= z_max for p in line):
            continue
        seen.add(wid)
        if svc == "driveway":
            driveways.append(line)
        elif svc == "parking_aisle":
            aisles.append(line)
        elif svc is None:
            service.append(line)

    return {
        "source": "OpenStreetMap (ODbL)",
        "parking": parking,
        "driveways": driveways,
        "aisles": aisles,
        "service": service,
    }


def main() -> None:
    meta = json.loads(META_PATH.read_text())
    query = overpass_query(meta["south"], meta["west"], meta["north"], meta["east"])
    data = fetch_overpass(query)
    payload = bake(data, meta)
    OUT_PATH.write_text(json.dumps(payload, separators=(",", ":")))
    print(
        "wrote",
        OUT_PATH,
        "parking",
        len(payload["parking"]),
        "driveways",
        len(payload["driveways"]),
        "aisles",
        len(payload["aisles"]),
        "service",
        len(payload["service"]),
        "bytes",
        OUT_PATH.stat().st_size,
        flush=True,
    )


if __name__ == "__main__":
    main()
