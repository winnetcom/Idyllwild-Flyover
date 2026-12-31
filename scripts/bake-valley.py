#!/usr/bin/env python3
"""Bake USGS imagery + AWS terrarium elevation for the Idyllwild / San Jacinto slice.

CRITICAL: lat0 / lon0 / mPerLat / mPerLon are frozen so every existing world
coordinate (buildings, paving, routes, waypoints, Idypark, Garage start view)
stays put. Only the north bound (and thus xMin) grows when NORTH increases.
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

# Idyllwild tile — south/west/east frozen; north reaches San Jacinto Peak + margin.
SOUTH, WEST, NORTH, EAST = 33.71, -116.758, 33.828, -116.662
# Frozen origin / scales from the seed bake (do not recompute).
LAT0 = 33.745999999999995
LON0 = -116.71000000000001
M_LAT = 111_132.0
M_LON = 92_563.09127707206

ROOT = Path(__file__).resolve().parents[1] / "public" / "terrain"
CACHE = Path("/tmp/yt-cache")
ZOOM_IMG = 15
ZOOM_ELEV = 14

# Same cell size as the seed bake (~11.1 m NS / ~11.1 m EW).
ELEV_COLS = 800
PREV_NORTH = 33.782
PREV_ROWS = 720
ELEV_ROWS = 1 + round((NORTH - SOUTH) / (PREV_NORTH - SOUTH) * (PREV_ROWS - 1))

# Desktop color long-edge; mobile kept near today's pixel budget.
COLOR_MAX_EDGE = 4096
MOBILE_MAX_PIXELS = 1792 * 1616

SUMMIT_LAT, SUMMIT_LON = 33.8144, -116.6794
SUMMIT_SEARCH_M = 60.0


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
    req = urllib.request.Request(url, headers={"User-Agent": "idyllwild-flyover/1.0"})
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
    import numpy as np

    rows, cols = h.shape
    cx, cz = to_xz(SUMMIT_LAT, SUMMIT_LON)
    best = None
    for iy in range(rows):
        for ix in range(cols):
            # Cell centers in lat/lon via geo grid (row 0 = north).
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


def main() -> None:
    import numpy as np

    print(
        f"bounds S{SOUTH} W{WEST} N{NORTH} E{EAST} elev {ELEV_COLS}x{ELEV_ROWS}",
        flush=True,
    )
    assert ELEV_ROWS == 1179, f"expected 1179 rows for same cell size, got {ELEV_ROWS}"

    ROOT.mkdir(parents=True, exist_ok=True)
    prev_meta_path = ROOT / "meta.json"
    prev_meta = json.loads(prev_meta_path.read_text()) if prev_meta_path.exists() else {}
    # Refuse to silently shift the world origin.
    for key, expected in (
        ("lat0", LAT0),
        ("lon0", LON0),
        ("mPerLat", M_LAT),
        ("mPerLon", M_LON),
        ("west", WEST),
        ("south", SOUTH),
        ("east", EAST),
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
    mobile.save(ROOT / "color-mobile.jpg", quality=78, optimize=True, progressive=True)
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

    # Keep the previous DEM bytes for the overlapping south so existing
    # world coordinates (buildings, Garage, waypoints) stay within ~1 m.
    old_bin = Path("/tmp/idyll-bake-backup/elev.bin")
    old_meta_path = Path("/tmp/idyll-bake-backup/meta.json")
    old_meta = None
    old_h = None
    if old_bin.exists() and old_meta_path.exists():
        old_meta = json.loads(old_meta_path.read_text())
        old_h = np.fromfile(old_bin, dtype=np.float32).reshape(old_meta["rows"], old_meta["cols"])
        if old_h.shape[1] != ELEV_COLS:
            raise SystemExit(f"old elev cols {old_h.shape[1]} != {ELEV_COLS}")
        blend_m = 80.0  # soft seam just north of the old edge
        for iy in range(ELEV_ROWS):
            lat = NORTH - (iy / (ELEV_ROWS - 1)) * (NORTH - SOUTH)
            if lat > PREV_NORTH + blend_m / M_LAT:
                continue
            v_old = (old_meta["north"] - lat) / (old_meta["north"] - old_meta["south"])
            y = min(old_meta["rows"] - 1.001, max(0.0, v_old * (old_meta["rows"] - 1)))
            y0 = int(y)
            y1 = min(old_meta["rows"] - 1, y0 + 1)
            ty = y - y0
            row = old_h[y0] * (1.0 - ty) + old_h[y1] * ty
            if lat >= PREV_NORTH:
                # Blend new northern strip into the old north edge.
                t = (lat - PREV_NORTH) / (blend_m / M_LAT)
                t = float(np.clip(t, 0.0, 1.0))
                elev_arr[iy] = elev_arr[iy] * t + row * (1.0 - t)
            else:
                elev_arr[iy] = row
        print("composited previous elev into south overlap + blend", flush=True)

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

        def sample_old(lat: float, lon: float) -> float:
            u = (lon - old_meta["west"]) / (old_meta["east"] - old_meta["west"])
            v = (old_meta["north"] - lat) / (old_meta["north"] - old_meta["south"])
            x = min(old_meta["cols"] - 1.001, max(0.0, u * (old_meta["cols"] - 1)))
            y = min(old_meta["rows"] - 1.001, max(0.0, v * (old_meta["rows"] - 1)))
            x0, y0 = int(x), int(y)
            tx, ty = x - x0, y - y0
            return float(
                old_h[y0, x0] * (1 - tx) * (1 - ty)
                + old_h[y0, x0 + 1] * tx * (1 - ty)
                + old_h[y0 + 1, x0] * (1 - tx) * ty
                + old_h[y0 + 1, x0 + 1] * tx * ty
            )

        worst = 0.0
        for w in old_meta.get("waypoints", []):
            lat, lon = from_xz(w["x"], w["z"])
            d = abs(sample_h(elev_arr, lat, lon) - sample_old(lat, lon))
            worst = max(worst, d)
            print(f"  verify {w['id']:20} Δelev={d:.2f} m", flush=True)
        if worst > 1.0:
            raise SystemExit(f"elevation drift {worst:.2f} m exceeds 1 m tolerance")
        print(f"elevation verify ok (worst Δ={worst:.2f} m)", flush=True)

    summit_elev, s_lat, s_lon, s_x, s_z = find_summit(elev_arr)
    # Camera north of the sign so Idyllwild / the valley sit behind it.
    # Hover is chosen so the eye is ~40 m above the summit elevation
    # (not local ground, which drops quickly off the peak).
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
        # Telephoto so the trail sign reads from the ~40 m hover.
        "zoom": 4,
    }
    summit_label = {
        "name": "San Jacinto Peak",
        "x": round(s_x, 1),
        "y": round(summit_elev + 18.0, 1),
        "z": round(s_z, 1),
    }

    # Preserve existing places / river / labels; only append summit.
    waypoints = list(prev_meta.get("waypoints", []))
    waypoints = [w for w in waypoints if w.get("id") != "san-jacinto-peak"]
    waypoints.append(summit_wp)
    # Refresh ground from the new DEM so meta stays accurate without moving xz.
    for w in waypoints:
        if w.get("id") == "san-jacinto-peak":
            continue
        lat, lon = from_xz(w["x"], w["z"])
        w["ground"] = round(sample_h(elev_arr, lat, lon), 1)

    labels = [lb for lb in prev_meta.get("labels", []) if lb.get("name") != "San Jacinto Peak"]
    labels.append(summit_label)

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
    }
    (ROOT / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(
        "world",
        meta["xMin"],
        meta["xMax"],
        meta["zMin"],
        meta["zMax"],
        "rows",
        meta["rows"],
        flush=True,
    )
    print("summit waypoint", summit_wp, flush=True)


if __name__ == "__main__":
    main()
