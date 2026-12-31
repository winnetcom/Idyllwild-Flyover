#!/usr/bin/env python3
"""Bake USGS imagery + AWS terrarium elevation for the Idyllwild / San Jacinto slice.

CRITICAL: lat0 / lon0 / mPerLat / mPerLon are frozen so every existing world
coordinate (buildings, paving, routes, waypoints, Idypark, Garage start view)
stays put. Extending EAST only grows zMin (more negative); NORTH grows xMin.
"""

from __future__ import annotations

import json
import math
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from io import BytesIO
from pathlib import Path

from PIL import Image

# Idyllwild tile — south/west/north frozen; east reaches tram Mountain Station + margin.
SOUTH, WEST, NORTH, EAST = 33.71, -116.758, 33.828, -116.625
# Frozen origin / scales from the seed bake (do not recompute).
LAT0 = 33.745999999999995
LON0 = -116.71000000000001
M_LAT = 111_132.0
M_LON = 92_563.09127707206

ROOT = Path(__file__).resolve().parents[1] / "public" / "terrain"
CACHE = Path("/tmp/yt-cache")
ZOOM_IMG = 15
ZOOM_ELEV = 14

# Same cell size as the seed / PR #15 bake (~11.1 m).
# Rows stay at the PR #15 north extent; cols grow with the new eastern strip.
PREV_EAST = -116.662
PREV_COLS = 800
PREV_NORTH_SEED = 33.782
PREV_ROWS_SEED = 720
ELEV_ROWS = 1 + round((NORTH - SOUTH) / (PREV_NORTH_SEED - SOUTH) * (PREV_ROWS_SEED - 1))
ELEV_COLS = 1 + round((EAST - WEST) / (PREV_EAST - WEST) * (PREV_COLS - 1))

# Desktop color long-edge; mobile pixel budget held at/below PR #15 settled size
# even though the tile is wider (coarser mobile color + phone mesh segments in TS).
COLOR_MAX_EDGE = 4096
MOBILE_MAX_PIXELS = 1536 * 1408

SUMMIT_LAT, SUMMIT_LON = 33.8144, -116.6794
SUMMIT_SEARCH_M = 60.0

# Palm Springs Aerial Tramway Upper Terminal / Mountain Station (OSM node 254991961).
TRAM_LAT, TRAM_LON = 33.8133853, -116.638437


def deg2num(lat: float, lon: float, zoom: int) -> tuple[float, float]:
    n = 2.0**zoom
    x = (lon + 180.0) / 360.0 * n
    y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
    return x, y


def tile_range(zoom: int) -> tuple[int, int, int, int]:
    xw, ys = deg2num(SOUTH, WEST, zoom)
    xe, yn = deg2num(NORTH, EAST, zoom)
    return (
        math.floor(min(xw, xe)),
        math.floor(max(xw, xe)),
        math.floor(min(yn, ys)),
        math.floor(max(yn, ys)),
    )


def global_px(lat: float, lon: float, zoom: int) -> tuple[float, float]:
    n = 256 * 2.0**zoom
    x = (lon + 180.0) / 360.0 * n
    y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
    return x, y


def fetch(url: str, dest: Path) -> None:
    if dest.exists() and dest.stat().st_size > 400:
        try:
            Image.open(dest).verify()
            return
        except Exception:
            dest.unlink(missing_ok=True)
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "idyllwild-flyover-personal/1.0"})
    last = None
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=45) as res:
                data = res.read()
            if len(data) < 400:
                raise RuntimeError(f"short {len(data)}")
            Image.open(BytesIO(data)).verify()
            dest.write_bytes(data)
            return
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(0.4 * (attempt + 1))
    raise RuntimeError(f"failed {url}: {last}")


def stitch(kind: str, zoom: int, urls) -> Image.Image:
    x0, x1, y0, y1 = tile_range(zoom)
    tw, th = x1 - x0 + 1, y1 - y0 + 1
    print(f"stitch {kind} z{zoom} {tw}x{th} tiles", flush=True)
    jobs = []
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            dest = CACHE / kind / str(zoom) / f"{tx}_{ty}.img"
            jobs.append((urls(zoom, tx, ty), dest, tx, ty))
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = [pool.submit(fetch, url, dest) for url, dest, _, _ in jobs]
        done = 0
        for fut in as_completed(futs):
            fut.result()
            done += 1
            if done % 25 == 0 or done == len(futs):
                print(f"  {kind} {done}/{len(futs)}", flush=True)
    sample = Image.open(jobs[0][1])
    tile = sample.size[0]
    canvas = Image.new("RGB", (tw * tile, th * tile))
    for url, dest, tx, ty in jobs:
        im = Image.open(dest).convert("RGB")
        canvas.paste(im, ((tx - x0) * tile, (ty - y0) * tile))
    gx0, gy0 = x0 * tile, y0 * tile
    west_x, north_y = global_px(NORTH, WEST, zoom)
    east_x, south_y = global_px(SOUTH, EAST, zoom)
    left = max(0, math.floor(west_x - gx0))
    top = max(0, math.floor(north_y - gy0))
    right = min(canvas.width, math.ceil(east_x - gx0))
    bottom = min(canvas.height, math.ceil(south_y - gy0))
    cropped = canvas.crop((left, top, right, bottom))
    print(f"  {kind} cropped", cropped.size, flush=True)
    return cropped


def elev_from_rgb(im: Image.Image):
    import numpy as np

    arr = np.asarray(im).astype(np.float32)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    return r * 256.0 + g + b / 256.0 - 32768.0


def sample_h(h, lat: float, lon: float) -> float:
    rows, cols = h.shape
    u = (lon - WEST) / (EAST - WEST)
    v = (NORTH - lat) / (NORTH - SOUTH)
    x = min(cols - 1.001, max(0.0, u * (cols - 1)))
    y = min(rows - 1.001, max(0.0, v * (rows - 1)))
    x0, y0 = int(x), int(y)
    tx, ty = x - x0, y - y0
    return float(
        h[y0, x0] * (1 - tx) * (1 - ty)
        + h[y0, x0 + 1] * tx * (1 - ty)
        + h[y0 + 1, x0] * (1 - tx) * ty
        + h[y0 + 1, x0 + 1] * tx * ty
    )


def to_xz(lat: float, lon: float) -> tuple[float, float]:
    x = (LAT0 - lat) * M_LAT
    z = (LON0 - lon) * M_LON
    return x, z


def from_xz(x: float, z: float) -> tuple[float, float]:
    lat = LAT0 - x / M_LAT
    lon = LON0 - z / M_LON
    return lat, lon


def find_summit(h) -> tuple[float, float, float, float, float]:
    """True highest DEM cell within SUMMIT_SEARCH_M of the nominal summit."""
    rows, cols = h.shape
    cx, cz = to_xz(SUMMIT_LAT, SUMMIT_LON)
    best = None
    for iy in range(rows):
        for ix in range(cols):
            u = ix / (cols - 1)
            v = iy / (rows - 1)
            lon = WEST + u * (EAST - WEST)
            lat = NORTH - v * (NORTH - SOUTH)
            x, z = to_xz(lat, lon)
            if math.hypot(x - cx, z - cz) > SUMMIT_SEARCH_M:
                continue
            elev = float(h[iy, ix])
            if best is None or elev > best[0]:
                best = (elev, lat, lon, x, z)
    if best is None:
        raise RuntimeError("no DEM cells within summit search radius")
    elev, lat, lon, x, z = best
    print(
        f"summit cell elev={elev:.1f}m lat={lat:.6f} lon={lon:.6f} x={x:.1f} z={z:.1f}",
        flush=True,
    )
    return elev, lat, lon, x, z


def resize_color(im: Image.Image, max_edge: int) -> Image.Image:
    scale = min(1.0, max_edge / max(im.size))
    if scale >= 1:
        return im
    return im.resize(
        (max(1, int(im.width * scale)), max(1, int(im.height * scale))),
        Image.Resampling.LANCZOS,
    )


def resize_mobile(im: Image.Image) -> Image.Image:
    pixels = im.width * im.height
    if pixels <= MOBILE_MAX_PIXELS:
        return im
    scale = math.sqrt(MOBILE_MAX_PIXELS / pixels)
    return im.resize(
        (max(1, int(im.width * scale)), max(1, int(im.height * scale))),
        Image.Resampling.LANCZOS,
    )


def sample_grid(h, meta: dict, lat: float, lon: float) -> float:
    u = (lon - meta["west"]) / (meta["east"] - meta["west"])
    v = (meta["north"] - lat) / (meta["north"] - meta["south"])
    x = min(meta["cols"] - 1.001, max(0.0, u * (meta["cols"] - 1)))
    y = min(meta["rows"] - 1.001, max(0.0, v * (meta["rows"] - 1)))
    x0, y0 = int(x), int(y)
    tx, ty = x - x0, y - y0
    return float(
        h[y0, x0] * (1 - tx) * (1 - ty)
        + h[y0, x0 + 1] * tx * (1 - ty)
        + h[y0 + 1, x0] * (1 - tx) * ty
        + h[y0 + 1, x0 + 1] * tx * ty
    )


def main() -> None:
    import numpy as np

    print(
        f"bounds S{SOUTH} W{WEST} N{NORTH} E{EAST} elev {ELEV_COLS}x{ELEV_ROWS}",
        flush=True,
    )
    assert ELEV_ROWS == 1179, f"expected 1179 rows for same cell size, got {ELEV_ROWS}"
    assert ELEV_COLS == 1108, f"expected 1108 cols for same cell size, got {ELEV_COLS}"

    ROOT.mkdir(parents=True, exist_ok=True)
    prev_meta_path = ROOT / "meta.json"
    prev_meta = json.loads(prev_meta_path.read_text()) if prev_meta_path.exists() else {}
    # Refuse to silently shift the world origin / frozen edges.
    for key, expected in (
        ("lat0", LAT0),
        ("lon0", LON0),
        ("mPerLat", M_LAT),
        ("mPerLon", M_LON),
        ("west", WEST),
        ("south", SOUTH),
        ("north", NORTH),
    ):
        if key in prev_meta and abs(float(prev_meta[key]) - expected) > 1e-9:
            raise SystemExit(f"refusing to change frozen {key}: {prev_meta[key]} -> {expected}")

    color = stitch(
        "usgs",
        ZOOM_IMG,
        lambda z, x, y: (
            "https://basemap.nationalmap.gov/arcgis/rest/services/"
            f"USGSImageryOnly/MapServer/tile/{z}/{y}/{x}"
        ),
    )
    color = resize_color(color, COLOR_MAX_EDGE)
    color.save(ROOT / "color.jpg", quality=84, optimize=True, progressive=True)
    print("color", color.size, (ROOT / "color.jpg").stat().st_size, flush=True)

    mobile = resize_mobile(color)
    mobile.save(ROOT / "color-mobile.jpg", quality=76, optimize=True, progressive=True)
    print("color-mobile", mobile.size, (ROOT / "color-mobile.jpg").stat().st_size, flush=True)

    elev_im = stitch(
        "terr",
        ZOOM_ELEV,
        lambda z, x, y: f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
    )
    h_hi = elev_from_rgb(elev_im).astype(np.float32)
    print(
        "elev raw",
        h_hi.shape,
        "min",
        float(h_hi.min()),
        "max",
        float(h_hi.max()),
        flush=True,
    )

    elev_img = Image.fromarray(h_hi, mode="F").resize(
        (ELEV_COLS, ELEV_ROWS), Image.Resampling.BILINEAR
    )
    elev_arr = np.array(elev_img, dtype=np.float32, copy=True)

    # Keep the previous DEM bytes for the overlapping west so existing
    # world coordinates (buildings, Garage, waypoints) stay within ~1 m.
    old_bin = Path("/tmp/idyll-bake-backup/elev.bin")
    old_meta_path = Path("/tmp/idyll-bake-backup/meta.json")
    old_meta = None
    old_h = None
    if old_bin.exists() and old_meta_path.exists():
        old_meta = json.loads(old_meta_path.read_text())
        old_h = np.fromfile(old_bin, dtype=np.float32).reshape(old_meta["rows"], old_meta["cols"])
        blend_m = 80.0  # soft seam just east of the old edge
        for iy in range(ELEV_ROWS):
            lat = NORTH - (iy / (ELEV_ROWS - 1)) * (NORTH - SOUTH)
            for ix in range(ELEV_COLS):
                lon = WEST + (ix / (ELEV_COLS - 1)) * (EAST - WEST)
                if lon > PREV_EAST + blend_m / M_LON:
                    continue
                old_val = sample_grid(old_h, old_meta, lat, lon)
                if lon >= PREV_EAST:
                    t = (lon - PREV_EAST) / (blend_m / M_LON)
                    t = float(np.clip(t, 0.0, 1.0))
                    elev_arr[iy, ix] = elev_arr[iy, ix] * t + old_val * (1.0 - t)
                else:
                    elev_arr[iy, ix] = old_val
        print("composited previous elev into west overlap + east blend", flush=True)

    elev_arr.tofile(ROOT / "elev.bin")
    print(
        "elev.bin",
        elev_arr.shape,
        "range",
        float(elev_arr.min()),
        float(elev_arr.max()),
        (ROOT / "elev.bin").stat().st_size,
        flush=True,
    )

    # 16-bit preview PNG (same bias/scale as meta).
    enc = np.clip(np.round((elev_arr + 500.0) * 8.0), 0, 65535).astype(np.uint16)
    Image.fromarray(enc).save(ROOT / "elev.png")
    print("elev.png", (ROOT / "elev.png").stat().st_size, flush=True)

    # Verify existing waypoints against previous bake (within ~1 m).
    if old_meta is not None and old_h is not None:
        worst = 0.0
        for w in old_meta.get("waypoints", []):
            lat, lon = from_xz(w["x"], w["z"])
            # Skip places that were outside the previous east edge.
            if lon > float(old_meta["east"]) + 1e-6:
                continue
            d = abs(sample_h(elev_arr, lat, lon) - sample_grid(old_h, old_meta, lat, lon))
            worst = max(worst, d)
            print(f"  verify {w['id']:24} Δelev={d:.2f} m", flush=True)
        if worst > 1.0:
            raise SystemExit(f"elevation drift {worst:.2f} m exceeds 1 m tolerance")
        print(f"elevation verify ok (worst Δ={worst:.2f} m)", flush=True)

    summit_elev, s_lat, s_lon, s_x, s_z = find_summit(elev_arr)
    cam_x = s_x - 55.0
    cam_z = s_z
    cam_ground = sample_h(elev_arr, *from_xz(cam_x, cam_z))
    cam_hover = max(40.0, (summit_elev + 40.0) - cam_ground)
    summit_wp = {
        "id": "san-jacinto-peak",
        "name": "San Jacinto Peak",
        "x": round(cam_x, 1),
        "z": round(cam_z, 1),
        "hover": round(cam_hover, 1),
        "lookX": round(s_x, 1),
        "lookZ": round(s_z, 1),
        "lookY": round(summit_elev + 2.6, 1),
        "ground": round(cam_ground, 1),
        "zoom": 4,
    }
    summit_label = {
        "name": "San Jacinto Peak",
        "x": round(s_x, 1),
        "y": round(summit_elev + 18.0, 1),
        "z": round(s_z, 1),
    }

    tram_x, tram_z = to_xz(TRAM_LAT, TRAM_LON)
    tram_elev = sample_h(elev_arr, TRAM_LAT, TRAM_LON)
    tram_elev_ft = int(round(tram_elev * 3.280839895))
    # Vantage south-west of the station looking at the building (peak to the west).
    tram_cam_x = tram_x + 90.0
    tram_cam_z = tram_z + 160.0
    tram_cam_ground = sample_h(elev_arr, *from_xz(tram_cam_x, tram_cam_z))
    tram_hover = max(55.0, (tram_elev + 55.0) - tram_cam_ground)
    tram_wp = {
        "id": "tram-mountain-station",
        "name": "Tram Mountain Station",
        "x": round(tram_cam_x, 1),
        "z": round(tram_cam_z, 1),
        "hover": round(tram_hover, 1),
        "lookX": round(tram_x, 1),
        "lookZ": round(tram_z, 1),
        "lookY": round(tram_elev + 12.0, 1),
        "ground": round(tram_cam_ground, 1),
        "zoom": 2.4,
    }
    tram_label = {
        "name": "Tram Mountain Station",
        "x": round(tram_x, 1),
        "y": round(tram_elev + 22.0, 1),
        "z": round(tram_z, 1),
    }
    print(
        f"tram elev={tram_elev:.1f}m ({tram_elev_ft} ft) x={tram_x:.1f} z={tram_z:.1f}",
        flush=True,
    )

    waypoints = list(prev_meta.get("waypoints", []))
    waypoints = [
        w
        for w in waypoints
        if w.get("id") not in ("san-jacinto-peak", "tram-mountain-station")
    ]
    waypoints.append(summit_wp)
    waypoints.append(tram_wp)
    for w in waypoints:
        if w.get("id") in ("san-jacinto-peak", "tram-mountain-station"):
            continue
        lat, lon = from_xz(w["x"], w["z"])
        w["ground"] = round(sample_h(elev_arr, lat, lon), 1)

    skip_names = {"San Jacinto Peak", "Tram Mountain Station"}
    labels = [lb for lb in prev_meta.get("labels", []) if lb.get("name") not in skip_names]
    labels.append(summit_label)
    labels.append(tram_label)

    x_s, z_w = to_xz(SOUTH, WEST)
    x_n, z_e = to_xz(NORTH, EAST)
    meta = {
        "south": SOUTH,
        "west": WEST,
        "north": NORTH,
        "east": EAST,
        "lat0": LAT0,
        "lon0": LON0,
        "mPerLat": M_LAT,
        "mPerLon": M_LON,
        "elevBias": 500,
        "elevScale": 8,
        "cols": ELEV_COLS,
        "rows": ELEV_ROWS,
        "xMin": round(min(x_s, x_n), 1),
        "xMax": round(max(x_s, x_n), 1),
        "zMin": round(min(z_w, z_e), 1),
        "zMax": round(max(z_w, z_e), 1),
        "waypoints": waypoints,
        "river": prev_meta.get("river", []),
        "falls": prev_meta.get("falls", []),
        "labels": labels,
        "summit": {
            "lat": round(s_lat, 6),
            "lon": round(s_lon, 6),
            "x": round(s_x, 1),
            "z": round(s_z, 1),
            "elevM": round(summit_elev, 1),
            "elevFt": 10834,
        },
        "tramMountainStation": {
            "lat": TRAM_LAT,
            "lon": TRAM_LON,
            "x": round(tram_x, 1),
            "z": round(tram_z, 1),
            "elevM": round(tram_elev, 1),
            "elevFt": tram_elev_ft,
            "osmNode": 254991961,
            "osmBuilding": 46910671,
        },
    }
    (ROOT / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(
        "world",
        meta["xMin"],
        meta["xMax"],
        meta["zMin"],
        meta["zMax"],
        "cols",
        meta["cols"],
        "rows",
        meta["rows"],
        flush=True,
    )
    print("summit waypoint", summit_wp, flush=True)
    print("tram waypoint", tram_wp, flush=True)


if __name__ == "__main__":
    main()
