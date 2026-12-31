/**
 * Real Idyllwild / San Jacinto slice, meters.
 * Public-domain USGS imagery + terrarium elevation + OSM footprints.
 * +X south, -X north, +Z west, -Z east.
 */

export type Waypoint = {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  lookX: number;
  lookY: number;
  lookZ: number;
  hover: number;
  zoom?: number;
};

export type RiverPoint = { x: number; y: number; z: number };
export type FallSpan = {
  name: string;
  top: [number, number, number];
  foot: [number, number, number];
  width: number;
};
export type LabelPoint = { name: string; x: number; y: number; z: number };
/** Pre-baked OSM road-name candidates (world x/z). rank: 0 primary … 5 service. */
export type RoadLabelPoint = { name: string; rank: number; x: number; z: number };
/** OSM footprint: center x/z, width, depth, yaw (rad), wall height (m). */
export type BuildingFootprint = {
  x: number;
  z: number;
  w: number;
  d: number;
  angle: number;
  h: number;
};

type Meta = {
  south: number;
  west: number;
  north: number;
  east: number;
  lat0: number;
  lon0: number;
  mPerLat: number;
  mPerLon: number;
  cols: number;
  rows: number;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  waypoints: {
    id: string;
    name: string;
    x: number;
    z: number;
    hover: number;
    lookX: number;
    lookZ: number;
    lookY: number;
    zoom?: number;
  }[];
  river: RiverPoint[];
  falls: FallSpan[];
  labels: LabelPoint[];
  tramMountainStation?: {
    elevM: number;
    elevFt: number;
    x: number;
    z: number;
  };
};

export type PathPoint = { x: number; z: number };
export type BridgeSpan = { id: string; name: string; x: number; z: number; px: number; pz: number };
/** Pre-baked OSM parking polygons + driveway/aisle/service polylines (world x/z). */
export type PavingData = {
  parking: PathPoint[][];
  driveways: PathPoint[][];
  aisles: PathPoint[][];
  service: PathPoint[][];
};

export const WORLD = { xMin: -9113, xMax: 4000, zMin: -7868, zMax: 4443 };

export let WAYPOINTS: Waypoint[] = [];
export let RIVER: RiverPoint[] = [];
export let FALLS: FallSpan[] = [];
export let LABELS: LabelPoint[] = [];
export let ROAD_LABELS: RoadLabelPoint[] = [];
export let ROADS: PathPoint[][] = [];
export let TRAILS: PathPoint[][] = [];
export let TRAILS_WIDE: PathPoint[][] = [];
export let BRIDGES: BridgeSpan[] = [];
export let BUILDINGS: BuildingFootprint[] = [];
export let PAVING: PavingData = { parking: [], driveways: [], aisles: [], service: [] };
/** DEM-backed tram Mountain Station elev from meta (set on load). */
export let TRAM_STATION_META: { elevM: number; elevFt: number; x: number; z: number } | null =
  null;

let heights: Float32Array | null = null;
let meta: Meta | null = null;
/** Sparse grid of building indices for fast tree avoidance. */
let buildingCells: Map<string, number[]> | null = null;
const BUILDING_CELL = 48;

function parseXzPairs(raw: unknown): PathPoint[][] {
  if (!Array.isArray(raw)) return [];
  const out: PathPoint[][] = [];
  for (const line of raw) {
    if (!Array.isArray(line) || line.length < 2) continue;
    const pts: PathPoint[] = [];
    for (const p of line) {
      if (!Array.isArray(p) || p.length < 2) continue;
      const x = p[0];
      const z = p[1];
      if (typeof x !== "number" || typeof z !== "number") continue;
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      pts.push({ x, z });
    }
    if (pts.length >= 2) out.push(pts);
  }
  return out;
}

export async function loadTerrain(): Promise<void> {
  const [metaRes, elevRes, routeRes, buildingRes, roadLabelRes, pavingRes] = await Promise.all([
    fetch("/terrain/meta.json"),
    fetch("/terrain/elev.bin"),
    fetch("/terrain/routes.json"),
    fetch("/terrain/buildings.json"),
    fetch("/terrain/road-labels.json"),
    fetch("/terrain/paving.json"),
  ]);
  if (!metaRes.ok || !elevRes.ok) throw new Error("terrain");
  meta = (await metaRes.json()) as Meta;
  const buf = await elevRes.arrayBuffer();
  const next = new Float32Array(buf);
  if (next.length !== meta.cols * meta.rows) throw new Error("elev");
  heights = next;
  WORLD.xMin = meta.xMin;
  WORLD.xMax = meta.xMax;
  WORLD.zMin = meta.zMin;
  WORLD.zMax = meta.zMax;
  WAYPOINTS = meta.waypoints.map((w) => ({
    id: w.id,
    name: w.name,
    x: w.x,
    y: 0,
    z: w.z,
    lookX: w.lookX,
    lookY: w.lookY,
    lookZ: w.lookZ,
    hover: w.hover,
    ...(typeof w.zoom === "number" && w.zoom > 0 ? { zoom: w.zoom } : {}),
  }));
  RIVER = meta.river;
  FALLS = meta.falls;
  LABELS = meta.labels;
  ROAD_LABELS = [];
  ROADS = [];
  TRAILS = [];
  TRAILS_WIDE = [];
  BRIDGES = [];
  BUILDINGS = [];
  PAVING = { parking: [], driveways: [], aisles: [], service: [] };
  TRAM_STATION_META = null;
  if (
    meta.tramMountainStation &&
    typeof meta.tramMountainStation.elevM === "number" &&
    typeof meta.tramMountainStation.elevFt === "number" &&
    typeof meta.tramMountainStation.x === "number" &&
    typeof meta.tramMountainStation.z === "number"
  ) {
    TRAM_STATION_META = {
      elevM: meta.tramMountainStation.elevM,
      elevFt: meta.tramMountainStation.elevFt,
      x: meta.tramMountainStation.x,
      z: meta.tramMountainStation.z,
    };
  }
  buildingCells = null;
  if (routeRes.ok) {
    const routes = (await routeRes.json()) as {
      roads?: PathPoint[][];
      trails?: PathPoint[][];
      trailsWide?: PathPoint[][];
      bridges?: BridgeSpan[];
    };
    ROADS = routes.roads ?? [];
    TRAILS = routes.trails ?? [];
    TRAILS_WIDE = routes.trailsWide ?? [];
    BRIDGES = routes.bridges ?? [];
  }
  if (buildingRes.ok) {
    const payload = (await buildingRes.json()) as {
      buildings?: [number, number, number, number, number, number][];
    };
    const rows = payload.buildings ?? [];
    BUILDINGS = rows.map(([x, z, w, d, angle, h]) => ({ x, z, w, d, angle, h }));
    buildingCells = new Map();
    for (let i = 0; i < BUILDINGS.length; i++) {
      const b = BUILDINGS[i]!;
      const key = `${Math.floor(b.x / BUILDING_CELL)}:${Math.floor(b.z / BUILDING_CELL)}`;
      const bucket = buildingCells.get(key);
      if (bucket) bucket.push(i);
      else buildingCells.set(key, [i]);
    }
  }
  if (roadLabelRes.ok) {
    const payload = (await roadLabelRes.json()) as {
      labels?: { name?: unknown; rank?: unknown; x?: unknown; z?: unknown }[];
    };
    const rows = payload.labels ?? [];
    const out: RoadLabelPoint[] = [];
    for (const row of rows) {
      if (typeof row.name !== "string" || !row.name) continue;
      if (typeof row.rank !== "number" || !Number.isFinite(row.rank)) continue;
      if (typeof row.x !== "number" || !Number.isFinite(row.x)) continue;
      if (typeof row.z !== "number" || !Number.isFinite(row.z)) continue;
      out.push({ name: row.name, rank: row.rank | 0, x: row.x, z: row.z });
    }
    ROAD_LABELS = out;
  }
  if (pavingRes.ok) {
    const payload = (await pavingRes.json()) as {
      parking?: unknown;
      driveways?: unknown;
      aisles?: unknown;
      service?: unknown;
    };
    PAVING = {
      parking: parseXzPairs(payload.parking),
      driveways: parseXzPairs(payload.driveways),
      aisles: parseXzPairs(payload.aisles),
      service: parseXzPairs(payload.service),
    };
  }
}

export function geoUv(x: number, z: number): { u: number; v: number } {
  if (!meta) return { u: 0.5, v: 0.5 };
  const lat = meta.lat0 - x / meta.mPerLat;
  const lon = meta.lon0 - z / meta.mPerLon;
  return {
    u: (lon - meta.west) / (meta.east - meta.west),
    v: (lat - meta.south) / (meta.north - meta.south),
  };
}

export function terrainHeight(x: number, z: number): number {
  if (!heights || !meta) return 1200;
  const { u, v } = geoUv(x, z);
  if (u < 0 || v < 0 || u > 1 || v > 1) return 2600;
  const cols = meta.cols;
  const rows = meta.rows;
  const fx = u * (cols - 1);
  const fy = (1 - v) * (rows - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const x1 = Math.min(cols - 1, x0 + 1);
  const y1 = Math.min(rows - 1, y0 + 1);
  const h00 = heights[y0 * cols + x0]!;
  const h10 = heights[y0 * cols + x1]!;
  const h01 = heights[y1 * cols + x0]!;
  const h11 = heights[y1 * cols + x1]!;
  return h00 * (1 - tx) * (1 - ty) + h10 * tx * (1 - ty) + h01 * (1 - tx) * ty + h11 * tx * ty;
}

export function slopeAt(x: number, z: number): number {
  const e = 22;
  const dx = terrainHeight(x + e, z) - terrainHeight(x - e, z);
  const dz = terrainHeight(x, z + e) - terrainHeight(x, z - e);
  return Math.hypot(dx, dz) / (2 * e);
}

function distToRiver(x: number, z: number): number {
  let best = 1e9;
  for (let i = 0; i < RIVER.length - 1; i++) {
    const a = RIVER[i]!;
    const b = RIVER[i + 1]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const den = dx * dx + dz * dz + 1e-4;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / den));
    best = Math.min(best, Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
  }
  return best;
}

function nearLine(x: number, z: number, lines: PathPoint[][], pad: number): boolean {
  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i]!;
      const b = line[i + 1]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const den = dx * dx + dz * dz + 1e-4;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / den));
      if (Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)) < pad) return true;
    }
  }
  return false;
}

export type Scatter = { x: number; y: number; z: number; s: number; rot: number; hue: number };

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** True when (x,z) sits on (or barely beside) an OSM footprint. */
function onBuilding(x: number, z: number, pad: number): boolean {
  if (!buildingCells || BUILDINGS.length === 0) return false;
  const cx = Math.floor(x / BUILDING_CELL);
  const cz = Math.floor(z / BUILDING_CELL);
  for (let iz = -1; iz <= 1; iz++) {
    for (let ix = -1; ix <= 1; ix++) {
      const bucket = buildingCells.get(`${cx + ix}:${cz + iz}`);
      if (!bucket) continue;
      for (const bi of bucket) {
        const b = BUILDINGS[bi]!;
        const dx = x - b.x;
        const dz = z - b.z;
        const c = Math.cos(-b.angle);
        const s = Math.sin(-b.angle);
        const lx = dx * c - dz * s;
        const lz = dx * s + dz * c;
        if (Math.abs(lx) < b.w * 0.5 + pad && Math.abs(lz) < b.d * 0.5 + pad) return true;
      }
    }
  }
  return false;
}

export function scatterTrees(count: number): Scatter[] {
  const rand = mulberry32(0x70e51e);
  const out: Scatter[] = [];
  const pads = WAYPOINTS.map((w) => ({ x: w.x, z: w.z }));
  let tries = 0;
  while (out.length < count && tries < count * 16) {
    tries++;
    const x = WORLD.xMin + 280 + rand() * (WORLD.xMax - WORLD.xMin - 560);
    const z = WORLD.zMin + 280 + rand() * (WORLD.zMax - WORLD.zMin - 560);
    const h = terrainHeight(x, z);
    // San Jacinto mixed-conifer belt; leave Lily Rock / Suicide Rock faces bare.
    if (h < 1350 || h > 2350) continue;
    if (slopeAt(x, z) > 0.35) continue;
    if (distToRiver(x, z) < 10) continue;
    if (nearLine(x, z, ROADS, 16) || nearLine(x, z, TRAILS, 10) || nearLine(x, z, TRAILS_WIDE, 14)) continue;
    if (onBuilding(x, z, 2.5)) continue;
    if (pads.some((p) => Math.hypot(p.x - x, p.z - z) < 55)) continue;
    out.push({
      x,
      y: h,
      z,
      s: 12 + rand() * 16,
      rot: rand() * Math.PI,
      hue: rand(),
    });
  }
  return out;
}

export function constrainFlight(x: number, y: number, z: number): { x: number; y: number; z: number } {
  const ground = terrainHeight(x, z) + 8;
  if (y < ground) y = ground;
  const insetX = 90;
  const insetZ = 120;
  if (x < WORLD.xMin + insetX) x = WORLD.xMin + insetX;
  if (x > WORLD.xMax - insetX) x = WORLD.xMax - insetX;
  if (z > WORLD.zMax - insetZ) z = WORLD.zMax - insetZ;
  if (z < WORLD.zMin + insetZ) z = WORLD.zMin + insetZ;
  return { x, y, z };
}

export function headingFromYaw(yaw: number): { deg: number; text: string } {
  let deg = 90 - (yaw * 180) / Math.PI;
  deg = ((deg % 360) + 360) % 360;
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const text = dirs[Math.round(deg / 45) % 8] ?? "N";
  return { deg, text };
}

export function lookYawPitch(
  fromX: number,
  fromY: number,
  fromZ: number,
  toX: number,
  toY: number,
  toZ: number,
): { yaw: number; pitch: number } {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const dz = toZ - fromZ;
  const yaw = Math.atan2(-dx, -dz);
  const pitch = Math.atan2(dy, Math.hypot(dx, dz));
  return { yaw, pitch };
}
