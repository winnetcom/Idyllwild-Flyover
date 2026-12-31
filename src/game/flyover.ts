import * as THREE from "three";
import { ValleyAudio } from "@/game/audio";
import {
  clearLocalBuildingEdits,
  cloneBuildingEdits,
  cloneSavedPlace,
  exportBuildingEditsJson,
  formatEditsFilename,
  loadBundledBuildingEdits,
  loadLocalBuildingEdits,
  newEditsRev,
  normalizeSavedPlace,
  resolveSessionBuildingEdits,
  saveLocalBuildingEdits,
  toPublishableBuildingEdits,
  type BuildingEditsDoc,
  type SavedPlace,
} from "@/game/building-edits";
import { createBuildingSystem } from "@/game/buildings";
import { addIdypark } from "@/game/idypark";
import { addMountainStation, setTramStationElev } from "@/game/mountain-station";
import { addSummitSign } from "@/game/summit-sign";
import {
  FALLS,
  LABELS,
  PAVING,
  RIVER,
  ROAD_LABELS,
  ROADS,
  TRAILS,
  TRAILS_WIDE,
  BRIDGES,
  TRAM_STATION_META,
  WAYPOINTS,
  WORLD,
  constrainFlight,
  geoUv,
  headingFromYaw,
  loadTerrain,
  lookYawPitch,
  scatterTrees,
  slopeAt,
  terrainHeight,
  type PathPoint,
  type RoadLabelPoint,
  type Waypoint,
} from "@/game/terrain";
import { createTreeSystem } from "@/game/trees";
import type {
  DevLayer,
  DevTool,
  DevTreeKind,
  FlyoverApi,
  HudSnapshot,
  TimeOfDay,
  TouchState,
} from "@/game/types";

const LIM = (80 * Math.PI) / 180;
/** Straight-down pitch for the Top HUD button. */
const TOP_PITCH = -Math.PI / 2;
const TOP_PITCH_DUR = 0.55;
/** Hold-time ramp: start slow, ease to full cruise over continuous input. */
const MOVE_RAMP_DUR = 4;
const MOVE_RAMP_MIN = 0.12;
const TOD_ORDER: TimeOfDay[] = ["golden", "midday", "dusk"];

const LOOK = {
  golden: {
    label: "Golden hour",
    sun: [0.58, 0.4, 0.55],
    sunColor: "#ffe1b0",
    zenith: "#1d4f86",
    horizon: "#f3c49a",
    ground: "#6a5340",
    fill: "#d7e4f2",
    fog: "#efd0ae",
    // Slightly thinner so San Jacinto (~8–9 km north) stays readable from the village.
    density: 0.000034,
    hemiSky: "#f6dcc0",
    hemiGround: "#3d4a30",
    hemi: 0.55,
    sunI: 1.35,
    exposure: 1.05,
  },
  midday: {
    label: "Midday",
    sun: [0.12, 0.96, 0.18],
    sunColor: "#fff7e8",
    zenith: "#2f74c0",
    horizon: "#d5e6f4",
    ground: "#7d8c86",
    fill: "#e7f1f8",
    fog: "#d5e2ea",
    density: 0.00004,
    hemiSky: "#d5e6f5",
    hemiGround: "#4a5a40",
    hemi: 0.7,
    sunI: 1.15,
    exposure: 1.02,
  },
  dusk: {
    label: "Dusk",
    sun: [0.62, 0.14, 0.55],
    sunColor: "#ff8a55",
    zenith: "#12182e",
    horizon: "#c46248",
    ground: "#2a241c",
    fill: "#8aa0c0",
    fog: "#3a4558",
    density: 0.000065,
    hemiSky: "#6a4038",
    hemiGround: "#141810",
    hemi: 0.34,
    sunI: 0.55,
    exposure: 0.92,
  },
} as const;

const GROUND_VERT = /* glsl */ `
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vUv;
varying float vDist;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vUv = uv;
  vDist = length(cameraPosition - world.xyz);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const GROUND_FRAG = /* glsl */ `
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vUv;
varying float vDist;
uniform sampler2D uSat;
uniform sampler2D uRock;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSky;
uniform vec3 uGround;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uExposure;
float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
float vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash13(i), hash13(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(hash13(i + vec3(0.0, 1.0, 0.0)), hash13(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(hash13(i + vec3(0.0, 0.0, 1.0)), hash13(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(hash13(i + vec3(0.0, 1.0, 1.0)), hash13(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}
float fbm(vec3 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 3; i++) {
    s += a * vnoise(p);
    p = p * 2.02 + vec3(1.7, 9.2, 3.4);
    a *= 0.5;
  }
  return s;
}
void main() {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  vec2 uv = clamp(vUv, 0.001, 0.999);
  vec3 sat = texture2D(uSat, uv, -1.0).rgb;
  float luma = dot(sat, vec3(0.3, 0.5, 0.2));
  sat = mix(vec3(luma), sat, 1.16);
  sat = pow(max(sat, vec3(0.0)), vec3(0.94));
  float slope = clamp(1.0 - n.y, 0.0, 1.0);
  float cliff = smoothstep(0.36, 0.72, slope);
  float edge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
  float edgeFade = smoothstep(0.0, 0.04, edge);
  cliff *= mix(0.2, 1.0, edgeFade);
  float talus = smoothstep(0.1, 0.34, slope) * mix(0.35, 1.0, edgeFade);
  // Distant steep faces get worse satellite UV stretch — force world-space rock sooner.
  float stretchFix = smoothstep(0.22, 0.5, slope) * smoothstep(350.0, 1600.0, vDist);
  vec3 bn = pow(abs(n), vec3(5.0));
  bn /= (bn.x + bn.y + bn.z + 1e-4);
  vec3 p = vWorld;
  vec3 rockFar = texture2D(uRock, p.zy / 110.0).rgb * bn.x
    + texture2D(uRock, p.xz / 160.0).rgb * bn.y
    + texture2D(uRock, p.xy / 110.0).rgb * bn.z;
  vec3 rockNear = texture2D(uRock, p.zy / 22.0 + 3.1).rgb * bn.x
    + texture2D(uRock, p.xz / 28.0 + 1.7).rgb * bn.y
    + texture2D(uRock, p.xy / 22.0 + 2.2).rgb * bn.z;
  vec3 rock = mix(rockFar, rockNear, 0.55);
  float macro = dot(sat, vec3(0.25, 0.55, 0.2));
  rock = mix(rock, rock * (0.55 + macro), 0.65);
  float bands = fbm(vec3(vWorld.x * 0.004, vWorld.y * 0.008, vWorld.z * 0.004));
  rock *= 0.82 + 0.32 * bands;
  vec3 albedo = mix(sat, mix(sat * 0.85, rock, 0.35), talus * (1.0 - cliff));
  // Steep faces: tint triplanar rock with satellite color so UV stretch can't
  // turn granite into a flat gray curtain on the horizon.
  vec3 cliffAlbedo = rock * (0.55 + 0.95 * sat);
  float cliffMix = max(cliff, stretchFix * 0.9);
  albedo = mix(albedo, cliffAlbedo, cliffMix);
  float close = 1.0 - smoothstep(40.0, 220.0, vDist);
  vec3 grit = texture2D(uRock, vWorld.xz / 12.0).rgb;
  albedo = mix(albedo, albedo * mix(vec3(1.0), grit, 0.5), close * (1.0 - cliffMix) * 0.18);
  vec3 sun = normalize(uSunDir);
  float ndl = clamp(dot(n, sun) * 0.82 + 0.28, 0.0, 1.0);
  float ao = mix(1.0, 0.82, cliffMix * 0.7) * mix(1.0, 0.9, talus * (1.0 - cliff));
  vec3 amb = mix(uGround, uSky, n.y * 0.55 + 0.45);
  vec3 lit = albedo * (amb * 0.28 + uSunColor * ndl) * ao;
  vec3 view = normalize(cameraPosition - vWorld);
  float spec = pow(max(dot(reflect(-sun, n), view), 0.0), 36.0);
  lit += uSunColor * spec * cliffMix * 0.16;
  lit = mix(lit, vec3(0.62, 0.7, 0.78), smoothstep(8000.0, 22000.0, vDist) * 0.35);
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDist * vDist);
  float rimHaze = (1.0 - edgeFade) * smoothstep(1800.0, 5000.0, vDist);
  fog = max(fog, rimHaze * 0.28);
  // Dissolve sheer distant faces into horizon fog so they don't read as a curtain.
  float faceOn = smoothstep(0.12, 0.6, abs(dot(n, view)));
  float curtain = stretchFix * faceOn * smoothstep(400.0, 1500.0, vDist);
  lit = mix(lit, uFogColor, min(curtain * 1.05, 1.0));
  fog = max(fog, curtain * 0.75);
  vec3 outc = mix(lit, uFogColor, clamp(fog, 0.0, 0.85));
  gl_FragColor = vec4(outc * uExposure, 1.0);
}
`;

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vDir = world.xyz - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const SKY_FRAG = /* glsl */ `
varying vec3 vDir;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGround;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
void main() {
  vec3 dir = normalize(vDir);
  float h = dir.y;
  vec3 col = mix(uHorizon, uZenith, smoothstep(-0.02, 0.7, h));
  col = mix(uGround, col, smoothstep(-0.42, 0.1, h));
  float d = max(dot(dir, normalize(uSunDir)), 0.0);
  col += uSunColor * pow(d, 1600.0) * 1.55;
  col += uSunColor * pow(d, 12.0) * 0.42;
  col += uSunColor * pow(d, 3.0) * 0.07;
  gl_FragColor = vec4(col, 1.0);
}
`;

const WATER_VERT = /* glsl */ `
varying vec3 vWorld;
varying float vDist;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vDist = length(cameraPosition - world.xyz);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const WATER_FRAG = /* glsl */ `
varying vec3 vWorld;
varying float vDist;
uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform float uFogDensity;
void main() {
  float rip = sin(vWorld.x * 0.04) * sin(vWorld.z * 0.033);
  vec3 n = normalize(vec3(-rip * 0.05, 1.0, rip * 0.04));
  vec3 view = normalize(cameraPosition - vWorld);
  float fres = pow(1.0 - max(dot(view, n), 0.0), 3.0);
  vec3 col = mix(vec3(0.02, 0.24, 0.58), vec3(0.16, 0.52, 0.86), 0.58 + rip * 0.1);
  col = mix(col, vec3(0.72, 0.88, 0.98), fres * 0.38);
  float along = vWorld.z * 0.02 + vWorld.x * 0.011;
  float foamPatch = sin(along) * sin(vWorld.x * 0.07 + 1.7) * sin(vWorld.z * 0.031 + 0.4);
  float streak = smoothstep(0.2, 0.95, sin(vWorld.z * 0.55 + vWorld.x * 0.21));
  float foam = smoothstep(0.48, 0.86, foamPatch) * streak;
  col = mix(col, vec3(0.96, 0.98, 1.0), foam);
  float spec = pow(max(dot(reflect(-normalize(uSunDir), n), view), 0.0), 64.0);
  col += spec * 0.42;
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDist * vDist);
  col = mix(col, uFogColor, clamp(fog, 0.0, 1.0));
  gl_FragColor = vec4(col, 0.9);
}
`;

type Hooks = {
  onHud: (h: HudSnapshot) => void;
  onEngage: () => void;
  onFail: (message: string | null) => void;
  onPlaces: (places: { id: string; name: string; saved?: boolean }[]) => void;
  onDevChange?: (dev: boolean) => void;
  onDevSelection?: () => void;
};

type Blend = {
  t: number;
  dur: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  yaw0: number;
  pitch0: number;
  yaw1: number;
  pitch1: number;
};

const noop: FlyoverApi = {
  dispose() {},
  engage() {},
  next() {},
  cycleLight() {},
  toggleMute() {},
  toggleTopView() {},
  isTopView: () => false,
  nudgeCruise() {},
  halt() {},
  goTo() {},
  savePlace() {},
  removePlace() {},
  enterDevMode() {},
  exitDevMode() {},
  isDevMode: () => false,
  setDevLayer() {},
  getDevLayer: () => "buildings",
  setDevTool() {},
  getDevTool: () => "select",
  setDevTreeKind() {},
  getDevTreeKind: () => "pine",
  rotateSelected() {},
  resizeSelected() {},
  deleteSelected() {},
  undoDevEdit() {},
  resetBuildingEdits() {},
  exportBuildingEdits: () => "{}\n",
  getSendEditsFilename: () => "idyllwild-edits.json",
  markEditsSent() {},
  getSelectedBuilding: () => null,
  getSelectedTree: () => null,
};

function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}

function smooth01(t: number): number {
  return t * t * (3 - 2 * t);
}

function lerpAngle(a: number, b: number, t: number): number {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * t;
}

function loadTex(url: string): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(url, resolve, undefined, () => reject(new Error(url)));
  });
}

function buildGround(segX: number, segZ: number): THREE.BufferGeometry {
  const x0 = WORLD.xMin;
  const x1 = WORLD.xMax;
  const z0 = WORLD.zMin;
  const z1 = WORLD.zMax;
  const nx = segX + 1;
  const nz = segZ + 1;
  const pos = new Float32Array(nx * nz * 3);
  const uv = new Float32Array(nx * nz * 2);
  const idx = new Uint32Array(segX * segZ * 6);
  let k = 0;
  for (let iz = 0; iz < nz; iz++) {
    const z = z0 + ((z1 - z0) * iz) / segZ;
    for (let ix = 0; ix < nx; ix++) {
      const x = x0 + ((x1 - x0) * ix) / segX;
      const y = terrainHeight(x, z);
      const i = iz * nx + ix;
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;
      const g = geoUv(x, z);
      uv[i * 2] = g.u;
      uv[i * 2 + 1] = g.v;
      if (ix < segX && iz < segZ) {
        const a = i;
        const b = i + 1;
        const c = i + nx;
        const d = c + 1;
        idx[k++] = a;
        idx[k++] = c;
        idx[k++] = b;
        idx[k++] = b;
        idx[k++] = c;
        idx[k++] = d;
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  const n = geo.getAttribute("normal");
  let ny = 0;
  for (let i = 0; i < n.count; i += 40) ny += n.getY(i);
  if (ny < 0) {
    for (let i = 0; i < idx.length; i += 3) {
      const t = idx[i + 1]!;
      idx[i + 1] = idx[i + 2]!;
      idx[i + 2] = t;
    }
    geo.computeVertexNormals();
  }
  geo.computeBoundingSphere();
  return geo;
}

function densify(pts: { x: number; z: number }[], step: number): { x: number; z: number }[] {
  if (pts.length < 2) return pts;
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    }
  }
  const last = pts[pts.length - 1]!;
  out.push({ x: last.x, z: last.z });
  return out;
}

/** Terrain height that never samples the OOB sentinel (2600) — clamps into the tile. */
function boundHeight(x: number, z: number): number {
  const pad = 4;
  return terrainHeight(
    clamp(x, WORLD.xMin + pad, WORLD.xMax - pad),
    clamp(z, WORLD.zMin + pad, WORLD.zMax - pad),
  );
}

function inWorld(x: number, z: number, pad = 8): boolean {
  return x >= WORLD.xMin + pad && x <= WORLD.xMax - pad && z >= WORLD.zMin + pad && z <= WORLD.zMax - pad;
}

/** Split OSM polylines into contiguous on-map segments so OOB stubs can't form sky walls. */
function clipLinesToWorld(lines: { x: number; z: number }[][]): { x: number; z: number }[][] {
  const out: { x: number; z: number }[][] = [];
  for (const line of lines) {
    let cur: { x: number; z: number }[] = [];
    for (const p of line) {
      if (inWorld(p.x, p.z)) {
        cur.push(p);
      } else if (cur.length > 1) {
        out.push(cur);
        cur = [];
      } else {
        cur = [];
      }
    }
    if (cur.length > 1) out.push(cur);
  }
  return out;
}

function buildRiver(): THREE.BufferGeometry {
  const groups: { x: number; y: number; z: number }[][] = [];
  let cur: { x: number; y: number; z: number }[] = [];
  for (const p of RIVER) {
    const prev = cur[cur.length - 1];
    if (prev) {
      const d = Math.hypot(p.x - prev.x, p.z - prev.z);
      const climb = Math.abs(terrainHeight(p.x, p.z) - terrainHeight(prev.x, prev.z));
      if (d > 100 && climb > 80) {
        if (cur.length > 1) groups.push(cur);
        cur = [];
      }
    }
    cur.push(p);
  }
  if (cur.length > 1) groups.push(cur);
  const pos: number[] = [];
  const idx: number[] = [];
  // Strawberry Creek is a narrow mountain creek (~4–5 m), not a valley river.
  const half = 2.2;
  for (const group of groups) {
    const pts = densify(group, 28);
    const base = pos.length / 3;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)]!;
      const next = pts[Math.min(pts.length - 1, i + 1)]!;
      let dx = next.x - prev.x;
      let dz = next.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      const p = pts[i]!;
      const y = terrainHeight(p.x, p.z) + 0.9;
      pos.push(p.x - dz * half, y, p.z + dx * half, p.x + dz * half, y, p.z - dx * half);
      if (i < pts.length - 1) {
        const a = base + i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

function bridgeFrame(b: (typeof BRIDGES)[number]): {
  span: number;
  halfW: number;
  alongX: number;
  alongZ: number;
  sideX: number;
  sideZ: number;
  yA: number;
  yB: number;
} {
  const span = b.id === "vernalbridge" ? 22 : 58;
  const halfW = b.id === "vernalbridge" ? 3.6 : 12;
  const alongX = b.px;
  const alongZ = b.pz;
  const yc = terrainHeight(b.x, b.z);
  const endY = (s: number) => {
    const bank = terrainHeight(b.x + alongX * s, b.z + alongZ * s);
    return Math.min(bank, yc + 7) + 1.7;
  };
  return {
    span,
    halfW,
    alongX,
    alongZ,
    sideX: -b.pz,
    sideZ: b.px,
    yA: endY(span),
    yB: endY(-span),
  };
}

function deckHeight(x: number, z: number, base: number): number {
  let y = base;
  for (const bridge of BRIDGES) {
    const f = bridgeFrame(bridge);
    const dx = x - bridge.x;
    const dz = z - bridge.z;
    const along = dx * f.alongX + dz * f.alongZ;
    const across = dx * f.sideX + dz * f.sideZ;
    if (Math.abs(across) > f.halfW + 8) continue;
    if (Math.abs(along) > f.span + 46) continue;
    const onDeck = clamp((along + f.span) / (2 * f.span), 0, 1);
    const deck = f.yB + (f.yA - f.yB) * onDeck;
    const held = along > f.span ? f.yA : along < -f.span ? f.yB : deck;
    const alongFade = 1 - clamp((Math.abs(along) - f.span) / 46, 0, 1);
    const sideFade = 1 - clamp((Math.abs(across) - 4) / (f.halfW + 2), 0, 1);
    const w = alongFade * sideFade;
    y = y * (1 - w) + (held - 1.35) * w;
  }
  return y;
}

function gradePath(
  pts: { x: number; z: number }[],
  half: number,
  lift: number,
  opts: { step: number; smooth: number; cross: number; grade: number; skirt: boolean; deck: boolean; clear: boolean; center: boolean },
): { surface: THREE.BufferGeometry; skirt: THREE.BufferGeometry | null } {
  const line = densify(pts, opts.step);
  const n = line.length;
  const raw = new Array<number>(n);
  for (let i = 0; i < n; i++) raw[i] = boundHeight(line[i]!.x, line[i]!.z);
  let h = raw.slice();
  for (let pass = 0; pass < opts.smooth; pass++) {
    const next = h.slice();
    for (let i = 1; i < n - 1; i++) next[i] = h[i]! * 0.5 + (h[i - 1]! + h[i + 1]!) * 0.25;
    h = next;
  }
  if (opts.grade < 2) {
    for (let i = 1; i < n; i++) {
      const d = Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.z - line[i - 1]!.z) || 1;
      const cap = opts.grade * d;
      h[i] = clamp(h[i]!, h[i - 1]! - cap, h[i - 1]! + cap);
    }
    for (let i = n - 2; i >= 0; i--) {
      const d = Math.hypot(line[i]!.x - line[i + 1]!.x, line[i]!.z - line[i + 1]!.z) || 1;
      const cap = opts.grade * d;
      h[i] = clamp(h[i]!, h[i + 1]! - cap, h[i + 1]! + cap);
    }
  }
  if (opts.clear) {
    // Keep ribbons from sinking underground, but don't restore cliff climbs that grade flattened.
    for (let i = 0; i < n; i++) {
      if (h[i]! < raw[i]! - 1.25) h[i] = raw[i]! - 1.25;
    }
  }
  if (opts.deck) {
    for (let i = 0; i < n; i++) h[i] = deckHeight(line[i]!.x, line[i]!.z, h[i]!);
  }
  const pos = new Float32Array(n * 2 * 3);
  const skirtPos: number[] = [];
  const skirtIdx: number[] = [];
  const idx: number[] = [];
  // Max ribbon rise between consecutive samples — blocks sky-wall quads.
  const maxStepSlope = Math.max(opts.grade, 0.35) * 1.35;
  for (let i = 0; i < n; i++) {
    const prev = line[Math.max(0, i - 1)]!;
    const next = line[Math.min(n - 1, i + 1)]!;
    let dx = next.x - prev.x;
    let dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const p = line[i]!;
    const cy = h[i]! + lift;
    const lx = p.x - dz * half;
    const lz = p.z + dx * half;
    const rx = p.x + dz * half;
    const rz = p.z - dx * half;
    const cap = opts.cross * half;
    let ly = cy + clamp(boundHeight(lx, lz) + lift - cy, -cap, cap);
    let ry = cy + clamp(boundHeight(rx, rz) + lift - cy, -cap, cap);
    if (opts.clear) {
      // Keep deck just above terrain without a tall village-scale curb wall.
      const clearLift = Math.max(0.35, Math.min(0.7, lift + 0.12));
      ly = Math.max(ly, boundHeight(lx, lz) + clearLift);
      ry = Math.max(ry, boundHeight(rx, rz) + clearLift);
    }
    // Never let a single cross-section tip into a cliff face.
    const mid = (ly + ry) * 0.5;
    const edgeCap = Math.max(2.5, half * 0.85);
    ly = clamp(ly, mid - edgeCap, mid + edgeCap);
    ry = clamp(ry, mid - edgeCap, mid + edgeCap);
    pos[i * 6] = lx;
    pos[i * 6 + 1] = ly;
    pos[i * 6 + 2] = lz;
    pos[i * 6 + 3] = rx;
    pos[i * 6 + 4] = ry;
    pos[i * 6 + 5] = rz;
  }
  // Drop near-vertical quads (OOB / cliff artifacts that read as sky walls).
  for (let i = 0; i < n - 1; i++) {
    const horiz = Math.hypot(line[i + 1]!.x - line[i]!.x, line[i + 1]!.z - line[i]!.z) || 1;
    const y0 = (pos[i * 6 + 1]! + pos[i * 6 + 4]!) * 0.5;
    const y1 = (pos[(i + 1) * 6 + 1]! + pos[(i + 1) * 6 + 4]!) * 0.5;
    if (Math.abs(y1 - y0) > maxStepSlope * horiz + 8) continue;
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  if (opts.skirt) {
    // Rebuild skirts as a strip per side so the fill is continuous.
    skirtPos.length = 0;
    for (const sign of [-1, 1]) {
      const strip: { x: number; y: number; z: number; gx: number; gy: number; gz: number }[] = [];
      for (let i = 0; i < n; i++) {
        const prev = line[Math.max(0, i - 1)]!;
        const next = line[Math.min(n - 1, i + 1)]!;
        let dx = next.x - prev.x;
        let dz = next.z - prev.z;
        const len = Math.hypot(dx, dz) || 1;
        dx /= len;
        dz /= len;
        const y = (sign < 0 ? pos[i * 6 + 1] : pos[i * 6 + 4])!;
        const x = sign < 0 ? pos[i * 6]! : pos[i * 6 + 3]!;
        const z = sign < 0 ? pos[i * 6 + 2]! : pos[i * 6 + 5]!;
        // Skirt width scales with the ribbon so village roads don't read as highways.
        const skirtW = Math.max(1.2, Math.min(4.5, half * 1.15));
        const ox = x + (sign < 0 ? -dz : dz) * skirtW;
        const oz = z + (sign < 0 ? dx : -dx) * skirtW;
        const gy = Math.min(y - 0.2, boundHeight(ox, oz) + 0.3);
        if (y - gy < 0.45) continue;
        // Cap skirt drop so fill never stretches into a vertical wall.
        strip.push({ x, y: y - 0.1, z, gx: ox, gy: Math.max(gy, y - 3.5), gz: oz });
      }
      for (let i = 0; i < strip.length - 1; i++) {
        const a = strip[i]!;
        const b = strip[i + 1]!;
        const span = Math.hypot(b.x - a.x, b.z - a.z);
        if (span > 40 || Math.abs(b.y - a.y) > span * 1.2 + 4) continue;
        const base = skirtPos.length / 3;
        skirtPos.push(a.x, a.y, a.z, a.gx, a.gy, a.gz, b.x, b.y, b.z, b.gx, b.gy, b.gz);
        skirtIdx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  let skirt: THREE.BufferGeometry | null = null;
  if (skirtPos.length > 0) {
    skirt = new THREE.BufferGeometry();
    skirt.setAttribute("position", new THREE.BufferAttribute(new Float32Array(skirtPos), 3));
    skirt.setIndex(skirtIdx);
    skirt.computeBoundingSphere();
  }
  return { surface: geo, skirt };
}

/** Concatenate BufferGeometries into one draw-call mesh (disposes inputs). */
function mergeGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (geos.length === 0) return null;
  let vertCount = 0;
  let indexCount = 0;
  for (const g of geos) {
    const pos = g.getAttribute("position");
    if (!pos) continue;
    vertCount += pos.count;
    const idx = g.getIndex();
    indexCount += idx ? idx.count : 0;
  }
  if (vertCount === 0 || indexCount === 0) {
    for (const g of geos) g.dispose();
    return null;
  }
  const posOut = new Float32Array(vertCount * 3);
  const idxOut = new Uint32Array(indexCount);
  let vBase = 0;
  let iBase = 0;
  for (const g of geos) {
    const pos = g.getAttribute("position") as THREE.BufferAttribute | undefined;
    if (!pos) {
      g.dispose();
      continue;
    }
    const arr = pos.array as ArrayLike<number>;
    for (let i = 0; i < pos.count * 3; i++) posOut[vBase * 3 + i] = arr[i]!;
    const idx = g.getIndex();
    if (idx) {
      for (let i = 0; i < idx.count; i++) idxOut[iBase + i] = idx.getX(i) + vBase;
      iBase += idx.count;
    }
    vBase += pos.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(posOut, 3));
  geo.setIndex(new THREE.BufferAttribute(idxOut, 1));
  geo.computeBoundingSphere();
  return geo;
}

/** Subdivide a triangle in xz until edges are short enough to follow terrain. */
function subdivideTri(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  maxEdge: number,
  out: number[],
  lift: number,
  depth: number,
): void {
  const ab = Math.hypot(bx - ax, bz - az);
  const bc = Math.hypot(cx - bx, cz - bz);
  const ca = Math.hypot(ax - cx, az - cz);
  if (depth > 5 || (ab <= maxEdge && bc <= maxEdge && ca <= maxEdge)) {
    const ay = boundHeight(ax, az) + lift;
    const by = boundHeight(bx, bz) + lift;
    const cy = boundHeight(cx, cz) + lift;
    out.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    return;
  }
  // Split the longest edge.
  if (ab >= bc && ab >= ca) {
    const mx = (ax + bx) * 0.5;
    const mz = (az + bz) * 0.5;
    subdivideTri(ax, az, mx, mz, cx, cz, maxEdge, out, lift, depth + 1);
    subdivideTri(mx, mz, bx, bz, cx, cz, maxEdge, out, lift, depth + 1);
  } else if (bc >= ca) {
    const mx = (bx + cx) * 0.5;
    const mz = (bz + cz) * 0.5;
    subdivideTri(ax, az, bx, bz, mx, mz, maxEdge, out, lift, depth + 1);
    subdivideTri(ax, az, mx, mz, cx, cz, maxEdge, out, lift, depth + 1);
  } else {
    const mx = (cx + ax) * 0.5;
    const mz = (cz + az) * 0.5;
    subdivideTri(ax, az, bx, bz, mx, mz, maxEdge, out, lift, depth + 1);
    subdivideTri(mx, mz, bx, bz, cx, cz, maxEdge, out, lift, depth + 1);
  }
}

function parkingPatchGeometry(ring: PathPoint[], lift: number, maxEdge: number): THREE.BufferGeometry | null {
  if (ring.length < 3) return null;
  const contour: THREE.Vector2[] = [];
  for (const p of ring) {
    if (!inWorld(p.x, p.z, 0)) continue;
    const last = contour[contour.length - 1];
    if (last && last.x === p.x && last.y === p.z) continue;
    contour.push(new THREE.Vector2(p.x, p.z));
  }
  if (contour.length < 3) return null;
  const first = contour[0]!;
  const last = contour[contour.length - 1]!;
  if (first.x === last.x && first.y === last.y) contour.pop();
  if (contour.length < 3) return null;
  let faces: number[][];
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour, []);
  } catch {
    return null;
  }
  if (!faces || faces.length === 0) return null;
  const verts: number[] = [];
  const idx: number[] = [];
  for (const face of faces) {
    const ia = face[0]!;
    const ib = face[1]!;
    const ic = face[2]!;
    const a = contour[ia]!;
    const b = contour[ib]!;
    const c = contour[ic]!;
    const batch: number[] = [];
    subdivideTri(a.x, a.y, b.x, b.y, c.x, c.y, maxEdge, batch, lift, 0);
    for (let i = 0; i < batch.length; i += 9) {
      const base = verts.length / 3;
      verts.push(
        batch[i]!,
        batch[i + 1]!,
        batch[i + 2]!,
        batch[i + 3]!,
        batch[i + 4]!,
        batch[i + 5]!,
        batch[i + 6]!,
        batch[i + 7]!,
        batch[i + 8]!,
      );
      idx.push(base, base + 1, base + 2);
    }
  }
  if (verts.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

/** Flat asphalt parking patches — one merged mesh. */
function layParkingLots(scene: THREE.Scene, rings: PathPoint[][], phone: boolean): void {
  const lift = 0.38;
  const maxEdge = phone ? 22 : 12;
  const geos: THREE.BufferGeometry[] = [];
  for (const ring of rings) {
    const g = parkingPatchGeometry(ring, lift, maxEdge);
    if (g) geos.push(g);
  }
  const merged = mergeGeometries(geos);
  if (!merged) return;
  const mat = new THREE.MeshBasicMaterial({
    color: 0x4a4742,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const mesh = new THREE.Mesh(merged, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  scene.add(mesh);
}

/** Narrow driveway / aisle / service ribbons — one merged mesh, lighter than main roads. */
function layPavingRibbons(
  scene: THREE.Scene,
  bundles: { lines: PathPoint[][]; half: number }[],
  phone: boolean,
): void {
  const geos: THREE.BufferGeometry[] = [];
  const opts = {
    step: phone ? 16 : 12,
    smooth: 1,
    cross: 0.08,
    grade: 0.18,
    skirt: false,
    deck: false,
    clear: true,
    center: false,
  };
  for (const bundle of bundles) {
    for (const line of clipLinesToWorld(bundle.lines)) {
      if (line.length < 2) continue;
      const graded = gradePath(line, bundle.half, 0.4, opts);
      geos.push(graded.surface);
      if (graded.skirt) graded.skirt.dispose();
    }
  }
  const merged = mergeGeometries(geos);
  if (!merged) return;
  const mat = new THREE.MeshBasicMaterial({
    color: 0x5e5a54,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const mesh = new THREE.Mesh(merged, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  scene.add(mesh);
}

function layRibbon(
  scene: THREE.Scene,
  lines: { x: number; z: number }[][],
  core: number,
  edge: number,
  half: number,
  lift: number,
  opts: { step: number; smooth: number; cross: number; grade: number; skirt: boolean; deck: boolean; clear: boolean; center: boolean },
): void {
  const edgeMat = new THREE.MeshBasicMaterial({
    color: edge,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const coreMat = new THREE.MeshBasicMaterial({
    color: core,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5,
  });
  const skirtMat = new THREE.MeshBasicMaterial({
    color: 0x5c564e,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  for (const line of clipLinesToWorld(lines)) {
    if (line.length < 2) continue;
    const under = gradePath(line, half * 1.28, lift, opts);
    const over = gradePath(line, half, lift + 0.22, { ...opts, skirt: false });
    const underMesh = new THREE.Mesh(under.surface, edgeMat);
    const overMesh = new THREE.Mesh(over.surface, coreMat);
    underMesh.frustumCulled = false;
    overMesh.frustumCulled = false;
    underMesh.renderOrder = 2;
    overMesh.renderOrder = 3;
    scene.add(underMesh, overMesh);
    if (under.skirt) {
      const skirtMesh = new THREE.Mesh(under.skirt, skirtMat);
      skirtMesh.frustumCulled = false;
      skirtMesh.renderOrder = 2;
      scene.add(skirtMesh);
    }
    if (opts.center) {
      const stripe = gradePath(line, Math.max(0.14, half * 0.07), lift + 0.28, { ...opts, skirt: false, center: false });
      const stripeMat = new THREE.MeshBasicMaterial({
        color: 0x141414,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -8,
        polygonOffsetUnits: -8,
      });
      const stripeMesh = new THREE.Mesh(stripe.surface, stripeMat);
      stripeMesh.frustumCulled = false;
      stripeMesh.renderOrder = 5;
      scene.add(stripeMesh);
    }
  }
}

function addBox(
  scene: THREE.Scene,
  mat: THREE.Material,
  corners: [number, number, number][],
  order: number,
): void {
  const pos = new Float32Array(corners.flat());
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setIndex([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 6, 5, 7, 0, 1, 4, 4, 1, 5, 1, 3, 5, 5, 3, 7, 3, 2, 7, 7, 2, 6, 2, 0,
    6, 6, 0, 4,
  ]);
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  scene.add(mesh);
}

function layBridges(scene: THREE.Scene): void {
  const deckMat = new THREE.MeshBasicMaterial({
    color: 0xb7b1a6,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const stoneMat = new THREE.MeshBasicMaterial({ color: 0x7d756c, side: THREE.DoubleSide });
  const railMat = new THREE.MeshBasicMaterial({ color: 0x6a5340, side: THREE.DoubleSide });
  for (const bridge of BRIDGES) {
    const f = bridgeFrame(bridge);
    const yAt = (along: number) => {
      const t = clamp((along + f.span) / (2 * f.span), 0, 1);
      return f.yB + (f.yA - f.yB) * t;
    };
    const corner = (along: number, side: number, y: number): [number, number, number] => [
      bridge.x + f.alongX * along + f.sideX * side,
      y,
      bridge.z + f.alongZ * along + f.sideZ * side,
    ];
    const lip = f.halfW;
    addBox(
      scene,
      deckMat,
      [
        corner(f.span, lip, yAt(f.span)),
        corner(f.span, -lip, yAt(f.span)),
        corner(-f.span, lip, yAt(-f.span)),
        corner(-f.span, -lip, yAt(-f.span)),
        corner(f.span, lip, yAt(f.span) - 1.15),
        corner(f.span, -lip, yAt(f.span) - 1.15),
        corner(-f.span, lip, yAt(-f.span) - 1.15),
        corner(-f.span, -lip, yAt(-f.span) - 1.15),
      ],
      2,
    );
    for (const end of [1, -1] as const) {
      const along0 = f.span * end;
      const along1 = (f.span + 16) * end;
      const top = yAt(along0);
      const x = bridge.x + f.alongX * ((along0 + along1) / 2);
      const z = bridge.z + f.alongZ * ((along0 + along1) / 2);
      const base = Math.min(terrainHeight(x, z) + 0.2, top - 0.4);
      addBox(
        scene,
        stoneMat,
        [
          corner(along0, lip + 1.4, top - 0.15),
          corner(along0, -(lip + 1.4), top - 0.15),
          corner(along1, lip + 1.4, top - 0.15),
          corner(along1, -(lip + 1.4), top - 0.15),
          corner(along0, lip + 1.4, base),
          corner(along0, -(lip + 1.4), base),
          corner(along1, lip + 1.4, base),
          corner(along1, -(lip + 1.4), base),
        ],
        2,
      );
    }
    for (const side of [1, -1]) {
      const rail = lip - 0.7;
      const top = 0.95;
      addBox(
        scene,
        railMat,
        [
          corner(f.span, side * rail, yAt(f.span) + top),
          corner(f.span, side * (rail - 0.55), yAt(f.span) + top),
          corner(-f.span, side * rail, yAt(-f.span) + top),
          corner(-f.span, side * (rail - 0.55), yAt(-f.span) + top),
          corner(f.span, side * rail, yAt(f.span) + 0.15),
          corner(f.span, side * (rail - 0.55), yAt(f.span) + 0.15),
          corner(-f.span, side * rail, yAt(-f.span) + 0.15),
          corner(-f.span, side * (rail - 0.55), yAt(-f.span) + 0.15),
        ],
        5,
      );
    }
  }
}

function pineGeometry(): THREE.BufferGeometry {
  const parts = [0, Math.PI / 3, (Math.PI * 2) / 3].map((rot) => {
    const g = new THREE.PlaneGeometry(0.62, 1);
    g.translate(0, 0.5, 0);
    g.rotateY(rot);
    return g;
  });
  let count = 0;
  for (const g of parts) count += g.getAttribute("position").count;
  const pos = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const norm = new Float32Array(count * 3);
  const idx: number[] = [];
  let base = 0;
  for (const g of parts) {
    const p = g.getAttribute("position");
    const u = g.getAttribute("uv");
    const n = g.getAttribute("normal");
    const index = g.getIndex();
    for (let i = 0; i < p.count; i++) {
      pos[(base + i) * 3] = p.getX(i);
      pos[(base + i) * 3 + 1] = p.getY(i);
      pos[(base + i) * 3 + 2] = p.getZ(i);
      uv[(base + i) * 2] = u.getX(i);
      uv[(base + i) * 2 + 1] = u.getY(i);
      norm[(base + i) * 3] = n.getX(i);
      norm[(base + i) * 3 + 1] = n.getY(i);
      norm[(base + i) * 3 + 2] = n.getZ(i);
    }
    if (index) {
      for (let i = 0; i < index.count; i++) idx.push(index.getX(i) + base);
    }
    base += p.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("normal", new THREE.BufferAttribute(norm, 3));
  geo.setIndex(idx);
  return geo;
}

function softTex(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d")!;
  const grd = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  grd.addColorStop(0, "rgba(255,255,255,0.9)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function labelSprite(text: string): THREE.Sprite {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 512, 128);
  g.font = "600 52px Outfit, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "rgba(14, 20, 18, 0.55)";
  const w = Math.min(480, g.measureText(text).width + 48);
  g.beginPath();
  g.roundRect(256 - w / 2, 28, w, 72, 16);
  g.fill();
  g.fillStyle = "#e8f2ec";
  g.fillText(text, 256, 66);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
  const s = new THREE.Sprite(mat);
  s.center.set(0.5, 0);
  return s;
}

/** Max camera distance (m) at which a road label of each rank may appear. */
const ROAD_RANGE = [5200, 4000, 2600, 1700, 1100, 850];
/** Min spacing (m) between two labels of the same name. */
const ROAD_SAME = [780, 680, 560, 480, 400, 360];
/** Soft min spacing (m) between any two active road labels. */
const ROAD_SEP = [220, 200, 170, 150, 130, 120];

function roadLabelLines(text: string): string[] {
  if (text.length <= 22) return [text];
  const parts = text.split(/\s+/);
  if (parts.length < 2) return [text];
  let best = 1;
  let bestScore = Infinity;
  for (let i = 1; i < parts.length; i++) {
    const a = parts.slice(0, i).join(" ");
    const b = parts.slice(i).join(" ");
    const score = Math.abs(a.length - b.length) + Math.max(a.length, b.length) * 0.15;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return [parts.slice(0, best).join(" "), parts.slice(best).join(" ")];
}

function makeRoadLabelTexture(text: string): THREE.CanvasTexture {
  const lines = roadLabelLines(text);
  const c = document.createElement("canvas");
  c.width = 640;
  c.height = lines.length > 1 ? 120 : 88;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, c.width, c.height);
  g.font = "600 38px Outfit, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  const midY = c.height * 0.5;
  const lineH = 40;
  const startY = lines.length > 1 ? midY - lineH * 0.5 : midY;
  // Faint bar so text stays readable without competing with place-name pills.
  let maxW = 0;
  for (const line of lines) maxW = Math.max(maxW, g.measureText(line).width);
  const barW = Math.min(c.width - 16, maxW + 36);
  g.fillStyle = "rgba(22, 18, 14, 0.38)";
  g.beginPath();
  g.roundRect((c.width - barW) / 2, 10, barW, c.height - 20, 10);
  g.fill();
  g.lineWidth = 4;
  g.strokeStyle = "rgba(18, 14, 10, 0.78)";
  g.fillStyle = "#f3ebdc";
  for (let i = 0; i < lines.length; i++) {
    const y = startY + i * lineH;
    g.strokeText(lines[i]!, c.width / 2, y);
    g.fillText(lines[i]!, c.width / 2, y);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildDrone(): { root: THREE.Group; rotors: THREE.Group[] } {
  const root = new THREE.Group();
  const shell = new THREE.MeshLambertMaterial({ color: 0xd7dbd6 });
  const armMat = new THREE.MeshLambertMaterial({ color: 0x9aa29c });
  const motorMat = new THREE.MeshLambertMaterial({ color: 0x2c3134 });
  const bladeMat = new THREE.MeshBasicMaterial({
    color: 0xf4f7f2,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const gold = new THREE.MeshLambertMaterial({ color: 0xe4b15a });

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.07, 0.22), shell);
  root.add(body);
  const deck = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.016, 0.12), gold);
  deck.position.y = 0.044;
  root.add(deck);
  const lens = new THREE.Mesh(new THREE.SphereGeometry(0.038, 10, 8), gold);
  lens.position.set(0, -0.055, 0);
  root.add(lens);

  const rotors: THREE.Group[] = [];
  const mounts: [number, number][] = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [-0.5, 0.5],
    [0.5, 0.5],
  ];
  for (const [x, z] of mounts) {
    const len = Math.hypot(x, z);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(len, 0.03, 0.045), armMat);
    arm.position.set(x * 0.5, 0.02, z * 0.5);
    arm.rotation.y = Math.atan2(-z, x);
    root.add(arm);
    const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.065, 0.05, 12), motorMat);
    motor.position.set(x, 0.05, z);
    root.add(motor);
    const hub = new THREE.Group();
    hub.position.set(x, 0.085, z);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.24, 20), new THREE.MeshBasicMaterial({
      color: 0xf7f8f4,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      side: THREE.DoubleSide,
    }));
    disc.rotation.x = -Math.PI / 2;
    hub.add(disc);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.012, 0.03), bladeMat);
    hub.add(blade);
    const blade2 = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.012, 0.46), bladeMat);
    hub.add(blade2);
    root.add(hub);
    rotors.push(hub);
  }
  root.scale.setScalar(0.205);
  root.position.set(0, -0.08, 0.02);
  return { root, rotors };
}

export async function createFlyover(
  canvas: HTMLCanvasElement,
  touch: TouchState,
  hooks: Hooks,
): Promise<FlyoverApi> {
  const ua = navigator.userAgent || "";
  const ios =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === "MacIntel" && (navigator.maxTouchPoints ?? 0) > 1);
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  const cores = navigator.hardwareConcurrency ?? 4;
  const low = cores <= 2;
  // iOS / WKWebView must use the mobile path even when the simulator reports many cores.
  const phone = ios || coarse || cores <= 4;
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !phone && !low,
      alpha: false,
      powerPreference: "high-performance",
    });
  } catch {
    hooks.onFail("This browser couldn't start the valley view.");
    return noop;
  }
  // Cap phone DPR at 1 — halves the WebGL framebuffer vs devicePixelRatio 2/3.
  const pixelRatio = phone || low ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pixelRatio);
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    hooks.onFail("The valley view ran out of memory. Reload the page to try again.");
  });
  canvas.addEventListener("webglcontextrestored", () => {
    hooks.onFail(null);
  });
  renderer.setClearColor(0x24588f, 1);
  const bootW = canvas.clientWidth || window.innerWidth;
  const bootH = canvas.clientHeight || window.innerHeight;
  if (bootW > 2 && bootH > 2) renderer.setSize(bootW, bootH, false);
  renderer.clear();
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;

  try {
    await loadTerrain();
  } catch {
    hooks.onFail("The valley imagery didn't load.");
    renderer.dispose();
    return noop;
  }

  const scene = new THREE.Scene();
  // Far plane covers the extended north edge (~9 km from village to summit).
  const camera = new THREE.PerspectiveCamera(64, 1, 0.8, 64000);
  const rig = new THREE.Group();
  const bankPivot = new THREE.Group();
  rig.add(bankPivot);
  bankPivot.add(camera);
  scene.add(rig);

  const { root: drone, rotors } = buildDrone();
  const hudScene = new THREE.Scene();
  hudScene.add(drone);
  hudScene.add(new THREE.HemisphereLight(0xfff4e4, 0x24302c, 1.15));
  const hudSun = new THREE.DirectionalLight(0xffe1b0, 1.35);
  hudSun.position.set(1.4, 2.2, 1.6);
  hudScene.add(hudSun);
  const hudCam = new THREE.PerspectiveCamera(30, 1, 0.05, 20);
  hudCam.position.set(0, 0.92, 2.05);
  hudCam.lookAt(0, 0.02, -0.45);

  const sunDir = new THREE.Vector3(0.58, 0.4, 0.55).normalize();
  const sunColor = new THREE.Color("#ffe1b0");
  const skyCol = new THREE.Color("#f3c49a");
  const fillCol = new THREE.Color("#d7e4f2");
  const groundCol = new THREE.Color("#6a5340");
  const fogCol = new THREE.Color("#efd0ae");
  const zenithCol = new THREE.Color("#1d4f86");
  const hemiSkyCol = new THREE.Color("#f6dcc0");
  const hemiGroundCol = new THREE.Color("#3d4a30");
  let fogDensity = 0.000034;
  let exposure = 1.05;

  const hemi = new THREE.HemisphereLight(hemiSkyCol, hemiGroundCol, 0.55);
  const dir = new THREE.DirectionalLight(sunColor, 1.35);
  dir.position.copy(sunDir).multiplyScalar(8000);
  scene.add(hemi, dir, dir.target);

  let satTex: THREE.Texture;
  let rockTex: THREE.Texture;
  let pineTex: THREE.Texture;
  try {
    [satTex, rockTex, pineTex] = await Promise.all([
      loadTex(phone ? "/terrain/color-mobile.jpg" : "/terrain/color.jpg"),
      loadTex(phone ? "/terrain/rock-mobile.jpg" : "/terrain/rock.jpg"),
      loadTex(phone ? "/terrain/pine-mobile.png" : "/terrain/pine.png"),
    ]);
  } catch {
    hooks.onFail("The valley imagery didn't load.");
    renderer.dispose();
    return noop;
  }
  const aniso = phone ? 2 : renderer.capabilities.getMaxAnisotropy();
  satTex.colorSpace = THREE.NoColorSpace;
  satTex.anisotropy = aniso;
  satTex.wrapS = THREE.ClampToEdgeWrapping;
  satTex.wrapT = THREE.ClampToEdgeWrapping;
  satTex.minFilter = THREE.LinearMipmapLinearFilter;
  satTex.generateMipmaps = true;
  rockTex.colorSpace = THREE.NoColorSpace;
  rockTex.wrapS = THREE.MirroredRepeatWrapping;
  rockTex.wrapT = THREE.MirroredRepeatWrapping;
  rockTex.anisotropy = aniso;
  rockTex.minFilter = THREE.LinearMipmapLinearFilter;
  rockTex.generateMipmaps = true;
  pineTex.colorSpace = THREE.SRGBColorSpace;
  pineTex.anisotropy = aniso;
  pineTex.generateMipmaps = true;
  pineTex.minFilter = THREE.LinearMipmapLinearFilter;

  const groundMat = new THREE.ShaderMaterial({
    uniforms: {
      uSat: { value: satTex },
      uRock: { value: rockTex },
      uSunDir: { value: sunDir },
      uSunColor: { value: sunColor },
      uSky: { value: fillCol },
      uGround: { value: groundCol },
      uFogColor: { value: fogCol },
      uFogDensity: { value: fogDensity },
      uExposure: { value: exposure },
    },
    vertexShader: GROUND_VERT,
    fragmentShader: GROUND_FRAG,
    side: THREE.DoubleSide,
  });
  // Extended tile ~13.1 × 12.3 km. Desktop keeps ~similar cell size on the long axis;
  // phone holds vertex count at/below PR #15 (east extension) with a coarser grid.
  const groundSegX = low ? 220 : phone ? 300 : 720;
  const groundSegZ = low ? 240 : phone ? 320 : 640;
  const terrain = new THREE.Mesh(buildGround(groundSegX, groundSegZ), groundMat);
  terrain.frustumCulled = false;
  scene.add(terrain);

  const waterMat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir },
      uFogColor: { value: fogCol },
      uFogDensity: { value: fogDensity },
    },
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  scene.add(new THREE.Mesh(buildRiver(), waterMat));
  // Mountain-road scale: ~6.4 m two-lane (houses are ~13×9 m median).
  layRibbon(scene, ROADS, 0x4e4a45, 0x34312d, 3.2, 0.45, {
    step: 10,
    smooth: 3,
    cross: 0.05,
    grade: 0.14,
    skirt: true,
    deck: true,
    clear: true,
    center: true,
  });
  // OSM parking lots + driveways/aisles/service — 2 draw calls, draped on terrain.
  layParkingLots(scene, PAVING.parking, phone);
  layPavingRibbons(
    scene,
    [
      { lines: PAVING.driveways, half: 1.5 },
      { lines: PAVING.aisles, half: 2.2 },
      { lines: PAVING.service, half: 2.4 },
    ],
    phone,
  );
  // Single-track mountain trails (~2.0 m).
  layRibbon(scene, TRAILS, 0x8e6e4b, 0x5e4730, 1.0, 0.42, {
    step: 12,
    smooth: 1,
    cross: 0.55,
    grade: 0.9,
    skirt: false,
    deck: false,
    clear: false,
    center: false,
  });
  // Fire road / main trail (~3.4 m).
  layRibbon(scene, TRAILS_WIDE.slice(0, 2), 0xc79558, 0x543818, 1.7, 0.48, {
    step: 12,
    smooth: 2,
    cross: 0.4,
    grade: 0.75,
    skirt: false,
    deck: false,
    clear: false,
    center: false,
  });
  layRibbon(scene, TRAILS_WIDE.slice(2), 0xdcb972, 0x634519, 2.0, 0.52, {
    step: 12,
    smooth: 1,
    cross: 0.35,
    grade: 0.9,
    skirt: false,
    deck: false,
    clear: true,
    center: false,
  });
  layBridges(scene);

  const bundledEdits = await loadBundledBuildingEdits();
  const localEdits = loadLocalBuildingEdits();
  const resolved = resolveSessionBuildingEdits(bundledEdits, localEdits);
  if (resolved.clearLocal) clearLocalBuildingEdits();
  let sessionEdits = resolved.session;
  // Places are stored separately; keep session.places aligned with the bundle.
  sessionEdits.places = bundledEdits.places.map((p) => cloneSavedPlace(p));
  const buildings = createBuildingSystem(scene, sessionEdits);
  addIdypark(scene);
  addSummitSign(scene);
  if (TRAM_STATION_META) {
    setTramStationElev(TRAM_STATION_META.elevM, TRAM_STATION_META.elevFt);
  }
  addMountainStation(scene);

  const forest = scatterTrees(low ? 800 : phone ? 2800 : 4200);
  const pineMat = new THREE.MeshLambertMaterial({
    map: pineTex,
    alphaTest: 0.34,
    side: THREE.DoubleSide,
    color: 0xe7f0dc,
  });
  const pine = pineGeometry();
  const trees = createTreeSystem(scene, forest, pine, pineMat, sessionEdits.trees);

  const cloudTex = softTex();
  const cloudMat = new THREE.MeshBasicMaterial({
    map: cloudTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.38,
    side: THREE.DoubleSide,
  });
  const cloudBases: { mesh: THREE.Mesh; x: number; z: number; phase: number }[] = [];
  if (!low) {
    const spots = [
      [800, 3400, 4000, 1800, 900],
      [-600, 3600, 800, 2200, 1000],
      [200, 3900, -2500, 2400, 1100],
      [-1400, 3500, -5200, 2000, 900],
      [1500, 4100, -1000, 2600, 1200],
    ] as const;
    for (const [x, y, z, w, d] of spots) {
      for (let i = 0; i < 3; i++) {
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w * (0.72 + i * 0.18), d * (0.7 + i * 0.16)), cloudMat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(x + (i - 1) * w * 0.18, y + i * 40, z + (i - 1) * d * 0.12);
        scene.add(mesh);
        cloudBases.push({ mesh, x: mesh.position.x, z: mesh.position.z, phase: x * 0.001 + i });
      }
    }
  }

  const skyMat = new THREE.ShaderMaterial({
    uniforms: {
      uZenith: { value: zenithCol },
      uHorizon: { value: skyCol },
      uGround: { value: groundCol },
      uSunDir: { value: sunDir },
      uSunColor: { value: sunColor },
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(36000, 28, 18), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  scene.add(sky);
  scene.fog = new THREE.FogExp2(fogCol, fogDensity);

  const labels = LABELS.map((p) => {
    const s = labelSprite(p.name);
    s.position.set(p.x, p.y, p.z);
    scene.add(s);
    return s;
  });

  const roadLabelMax = low ? 8 : phone ? 11 : 14;
  const roadTexCache = new Map<string, THREE.CanvasTexture>();
  const roadSlots: {
    sprite: THREE.Sprite;
    mat: THREE.SpriteMaterial;
    name: string;
    rank: number;
  }[] = [];
  for (let i = 0; i < roadLabelMax; i++) {
    const mat = new THREE.SpriteMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      opacity: 0,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.center.set(0.5, 0.35);
    sprite.visible = false;
    sprite.renderOrder = 2;
    scene.add(sprite);
    roadSlots.push({ sprite, mat, name: "", rank: 5 });
  }
  const roadPick: { c: RoadLabelPoint; d: number; score: number }[] = [];
  let roadLabelT = 0;

  function roadTexture(name: string): THREE.CanvasTexture {
    let tex = roadTexCache.get(name);
    if (!tex) {
      tex = makeRoadLabelTexture(name);
      roadTexCache.set(name, tex);
    }
    return tex;
  }

  function nearPlaceLabel(x: number, z: number): boolean {
    for (let i = 0; i < LABELS.length; i++) {
      const p = LABELS[i]!;
      if (Math.hypot(p.x - x, p.z - z) < 95) return true;
    }
    return false;
  }

  function refreshRoadLabels(): void {
    roadPick.length = 0;
    const n = ROAD_LABELS.length;
    for (let i = 0; i < n; i++) {
      const c = ROAD_LABELS[i]!;
      const rank = c.rank < 0 ? 5 : c.rank > 5 ? 5 : c.rank;
      const range = ROAD_RANGE[rank]!;
      const dx = c.x - pos.x;
      const dz = c.z - pos.z;
      const d = Math.hypot(dx, dz);
      if (d > range || d < 55) continue;
      if (nearPlaceLabel(c.x, c.z)) continue;
      // Prefer major roads at distance; residential only when close.
      const score = d * (1 + rank * 0.22) - (5 - rank) * 180;
      roadPick.push({ c, d, score });
    }
    roadPick.sort((a, b) => a.score - b.score);

    const chosen: { c: RoadLabelPoint; d: number }[] = [];
    for (let i = 0; i < roadPick.length && chosen.length < roadLabelMax; i++) {
      const item = roadPick[i]!;
      const rank = item.c.rank < 0 ? 5 : item.c.rank > 5 ? 5 : item.c.rank;
      const sameMin = ROAD_SAME[rank]!;
      const sepMin = ROAD_SEP[rank]!;
      let ok = true;
      for (let j = 0; j < chosen.length; j++) {
        const o = chosen[j]!;
        const gap = Math.hypot(item.c.x - o.c.x, item.c.z - o.c.z);
        if (item.c.name === o.c.name && gap < sameMin) {
          ok = false;
          break;
        }
        if (gap < sepMin) {
          ok = false;
          break;
        }
      }
      if (ok) chosen.push({ c: item.c, d: item.d });
    }

    for (let i = 0; i < roadSlots.length; i++) {
      const slot = roadSlots[i]!;
      const pick = chosen[i];
      if (!pick) {
        slot.sprite.visible = false;
        slot.name = "";
        continue;
      }
      if (slot.name !== pick.c.name) {
        slot.mat.map = roadTexture(pick.c.name);
        slot.mat.needsUpdate = true;
        slot.name = pick.c.name;
      }
      slot.rank = pick.c.rank < 0 ? 5 : pick.c.rank > 5 ? 5 : pick.c.rank;
      const y = terrainHeight(pick.c.x, pick.c.z) + 7.5;
      slot.sprite.position.set(pick.c.x, y, pick.c.z);
      slot.sprite.visible = true;
    }
  }

  const markMat: THREE.MeshBasicMaterial[] = [];
  WAYPOINTS.forEach((wp) => {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xe4b15a,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    });
    markMat.push(mat);
    const gy = terrainHeight(wp.x, wp.z);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 260, 6), mat);
    beam.position.set(wp.x, gy + 150, wp.z);
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(9, 0), mat);
    gem.position.set(wp.x, gy + 290, wp.z);
    scene.add(beam, gem);
  });

  const audio = new ValleyAudio();
  const keys = new Set<string>();
  let qa: Set<string> | null = null;
  const held = (code: string) => (qa ? qa.has(code) : keys.has(code));

  const pos = new THREE.Vector3();
  const vel = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const wish = new THREE.Vector3();
  let yaw = 0;
  let pitch = -0.04;
  let bank = 0;
  let cruise = 42;
  const startWpIndex = Math.max(
    0,
    WAYPOINTS.findIndex((w) => w.id === "idyllwild-garage"),
  );
  let wpIndex = startWpIndex;
  let tod: TimeOfDay = "midday";
  let blend: Blend | null = null;
  let didEngage = false;
  let hudT = 0;
  let audioT = 0;
  let fov = 64;
  let zoom = 1;
  let pinchDist = 0;
  let pinching = false;
  let stopped = false;
  let smoothF = 0;
  let smoothS = 0;
  /** Seconds of continuous move input for the slow-start speed ramp. */
  let moveHold = 0;
  let topView = false;
  let savedTopPitch = 0;
  let pitchAnim: { t: number; dur: number; from: number; to: number } | null = null;
  let devMode = false;
  let devLayer: DevLayer = "buildings";
  let devTool: DevTool = "select";
  let devTreeKind: DevTreeKind = "pine";
  let savedDevPitch = 0;
  let savedDevZoom = 1;
  let draggingEdit = false;
  let dragPointerId: number | null = null;
  let dragMoved = false;
  let dragUndoPushed = false;
  const undoStack: BuildingEditsDoc[] = [];
  const ndc = new THREE.Vector2();
  const raycaster = new THREE.Raycaster();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hitPoint = new THREE.Vector3();

  function composeEdits(): BuildingEditsDoc {
    const b = buildings.toEdits();
    const doc: BuildingEditsDoc = {
      ...b,
      trees: trees.toEdits(),
      places: sessionEdits.places.map((p) => cloneSavedPlace(p)),
    };
    if (sessionEdits.rev) doc.rev = sessionEdits.rev;
    if (sessionEdits.exportedAt) doc.exportedAt = sessionEdits.exportedAt;
    if (sessionEdits.dirty) doc.dirty = true;
    return doc;
  }

  function applySessionEdits(doc: BuildingEditsDoc): void {
    buildings.setFromEdits(doc);
    trees.setFromEdits(doc.trees);
  }

  function pushUndo(): void {
    undoStack.push(cloneBuildingEdits(sessionEdits));
    // Keep undo shallow — full edit docs, not per-frame geometry copies.
    if (undoStack.length > 8) undoStack.shift();
  }

  function persistSession(): void {
    sessionEdits = composeEdits();
    sessionEdits.dirty = true;
    saveLocalBuildingEdits(sessionEdits);
    hooks.onDevSelection?.();
  }

  function groundAtClient(clientX: number, clientY: number): { x: number; z: number } | null {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    let y = terrainHeight(pos.x, pos.z);
    for (let i = 0; i < 3; i++) {
      groundPlane.constant = -y;
      if (!raycaster.ray.intersectPlane(groundPlane, hitPoint)) return null;
      y = terrainHeight(hitPoint.x, hitPoint.z);
    }
    return { x: hitPoint.x, z: hitPoint.z };
  }

  function placeAt(wp: Waypoint, snap: boolean): void {
    if (topView) {
      topView = false;
      pitchAnim = null;
    }
    moveHold = 0;
    const y = wp.y === 0 ? terrainHeight(wp.x, wp.z) + wp.hover : Math.max(wp.y, terrainHeight(wp.x, wp.z) + 5);
    const look = lookYawPitch(wp.x, y, wp.z, wp.lookX, wp.lookY, wp.lookZ);
    const dest = new THREE.Vector3(wp.x, y, wp.z);
    const nextPitch = clamp(look.pitch, -LIM, LIM);
    if (snap) {
      pos.copy(dest);
      yaw = look.yaw;
      pitch = nextPitch;
      vel.set(0, 0, 0);
      blend = null;
    } else {
      blend = {
        t: 0,
        dur: 0.55,
        from: pos.clone(),
        to: dest,
        yaw0: yaw,
        pitch0: pitch,
        yaw1: look.yaw,
        pitch1: nextPitch,
      };
      vel.set(0, 0, 0);
    }
  }

  function refreshMarks(): void {
    const nxt = wpIndex < WAYPOINTS.length ? (wpIndex + 1) % WAYPOINTS.length : -1;
    markMat.forEach((m, i) => {
      m.opacity = i === nxt ? 0.55 : 0.12;
    });
  }

  const PLACE_KEY = "yosemite-flyover-places";
  type Spot = Waypoint & { saved?: boolean; zoom?: number; published?: boolean };
  const spots: Spot[] = WAYPOINTS.map((w) => ({ ...w }));
  const waypointIds = new Set(WAYPOINTS.map((w) => w.id));
  const bundledPlaceIds = new Set<string>();
  for (const p of bundledEdits.places) {
    if (waypointIds.has(p.id) || bundledPlaceIds.has(p.id)) continue;
    bundledPlaceIds.add(p.id);
    spots.push({ ...cloneSavedPlace(p), published: true });
  }
  try {
    const raw = localStorage.getItem(PLACE_KEY);
    const list = raw ? (JSON.parse(raw) as Spot[]) : [];
    if (Array.isArray(list)) {
      let trimmed = false;
      const kept: Spot[] = [];
      for (const s of list) {
        if (!s || typeof s.id !== "string" || typeof s.name !== "string") continue;
        if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.z)) continue;
        // Published bundle already has this place — drop the local duplicate.
        if (waypointIds.has(s.id) || bundledPlaceIds.has(s.id)) {
          trimmed = true;
          continue;
        }
        kept.push(s);
        spots.push({ ...s, saved: true });
      }
      if (trimmed) {
        try {
          localStorage.setItem(
            PLACE_KEY,
            JSON.stringify(kept.map(({ saved: _s, published: _p, ...rest }) => rest)),
          );
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* keep the built-in places */
  }

  function persistSpots(): void {
    const saved = spots
      .filter((s) => s.saved)
      .map(({ saved: _saved, published: _published, ...rest }) => rest);
    localStorage.setItem(PLACE_KEY, JSON.stringify(saved));
  }

  function collectExportPlaces(): SavedPlace[] {
    const out: SavedPlace[] = [];
    const seen = new Set<string>();
    for (const p of sessionEdits.places) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      out.push(cloneSavedPlace(p));
    }
    for (const s of spots) {
      if (!s.saved) continue;
      if (seen.has(s.id)) continue;
      const place = normalizeSavedPlace(s);
      if (!place) continue;
      seen.add(place.id);
      out.push(place);
    }
    return out;
  }

  let lastSendDoc: BuildingEditsDoc | null = null;

  function buildSendDoc(): BuildingEditsDoc {
    const base = composeEdits();
    lastSendDoc = toPublishableBuildingEdits(base, collectExportPlaces(), {
      rev: newEditsRev(),
      exportedAt: new Date().toISOString(),
    });
    return lastSendDoc;
  }

  function publishPlaces(): void {
    hooks.onPlaces(spots.map((s) => ({ id: s.id, name: s.name, saved: Boolean(s.saved) })));
  }

  placeAt(WAYPOINTS[startWpIndex]!, true);
  refreshMarks();
  publishPlaces();

  function applyTod(next: TimeOfDay): void {
    tod = next;
    const L = LOOK[next];
    sunDir.set(L.sun[0], L.sun[1], L.sun[2]).normalize();
    sunColor.set(L.sunColor);
    zenithCol.set(L.zenith);
    skyCol.set(L.horizon);
    fillCol.set(L.fill);
    groundCol.set(L.ground);
    fogCol.set(L.fog);
    hemiSkyCol.set(L.hemiSky);
    hemiGroundCol.set(L.hemiGround);
    fogDensity = L.density;
    exposure = L.exposure;
    hemi.intensity = L.hemi;
    dir.intensity = L.sunI;
    dir.position.copy(sunDir).multiplyScalar(8000);
    dir.color.copy(sunColor);
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.copy(fogCol);
      scene.fog.density = fogDensity;
    }
    groundMat.uniforms.uFogDensity!.value = fogDensity;
    groundMat.uniforms.uExposure!.value = exposure;
    waterMat.uniforms.uFogDensity!.value = fogDensity;
    renderer.setClearColor(fogCol, 1);
  }
  // Always open in daylight; cycleLight still walks golden → midday → dusk afterward.
  applyTod("midday");

  function emitHud(): void {
    const h = terrainHeight(pos.x, pos.z);
    const head = headingFromYaw(yaw);
    const boosting = held("ShiftLeft") || held("ShiftRight") || touch.boost;
    const shot: HudSnapshot = {
      alt: Math.round(pos.y),
      agl: Math.max(0, Math.round(pos.y - h)),
      speed: vel.length(),
      cruise,
      zoom,
      heading: head.deg,
      headingText: head.text,
      waypoint: spots[wpIndex]?.name ?? "Valley",
      tod,
      todLabel: LOOK[tod].label,
      muted: audio.muted,
      boosting,
      engaged: didEngage,
      topView,
    };
    hooks.onHud(shot);
  }

  function engage(): void {
    audio.unlock();
    if (didEngage) return;
    didEngage = true;
    hooks.onEngage();
    emitHud();
  }

  function next(): void {
    wpIndex = (wpIndex + 1) % spots.length;
    placeAt(spots[wpIndex]!, false);
    refreshMarks();
    emitHud();
  }

  function goTo(id: string): void {
    const i = spots.findIndex((w) => w.id === id);
    if (i < 0) return;
    wpIndex = i;
    const spot = spots[wpIndex]!;
    if (spot.zoom && spot.zoom > 0) zoom = spot.zoom;
    placeAt(spot, false);
    refreshMarks();
    emitHud();
  }

  function savePlace(name: string): void {
    const clean = name.trim().slice(0, 40);
    if (!clean) return;
    const dist = 900;
    const horiz = Math.cos(pitch) * dist;
    spots.push({
      id: `saved-${Date.now()}`,
      name: clean,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      hover: Math.max(8, pos.y - terrainHeight(pos.x, pos.z)),
      lookX: pos.x - Math.sin(yaw) * horiz,
      lookY: pos.y + Math.sin(pitch) * dist,
      lookZ: pos.z - Math.cos(yaw) * horiz,
      zoom,
      saved: true,
    });
    wpIndex = spots.length - 1;
    persistSpots();
    publishPlaces();
    emitHud();
  }

  function removePlace(id: string): void {
    const i = spots.findIndex((s) => s.saved && s.id === id);
    if (i < 0) return;
    spots.splice(i, 1);
    if (wpIndex >= spots.length) wpIndex = Math.max(0, spots.length - 1);
    else if (i < wpIndex) wpIndex -= 1;
    persistSpots();
    publishPlaces();
    emitHud();
  }

  function cycleLight(): void {
    const i = TOD_ORDER.indexOf(tod);
    applyTod(TOD_ORDER[(i + 1) % TOD_ORDER.length]!);
    emitHud();
  }

  function toggleMute(): void {
    audio.setMuted(!audio.muted);
    emitHud();
  }

  function toggleTopView(): void {
    engage();
    if (topView) {
      topView = false;
      const dest = clamp(savedTopPitch, -LIM, LIM);
      pitchAnim = { t: 0, dur: TOP_PITCH_DUR, from: pitch, to: dest };
    } else {
      savedTopPitch = pitch;
      topView = true;
      pitchAnim = { t: 0, dur: TOP_PITCH_DUR, from: pitch, to: TOP_PITCH };
    }
    emitHud();
  }

  function nudgeCruise(dirN: number): void {
    cruise = clamp(cruise + dirN * 4, 16, 120);
    emitHud();
  }

  function halt(): void {
    vel.set(0, 0, 0);
    smoothF = 0;
    smoothS = 0;
    moveHold = 0;
    touch.ax = 0;
    touch.ay = 0;
    touch.up = 0;
    touch.boost = false;
    blend = null;
    emitHud();
  }

  function enterDevMode(): void {
    engage();
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    looking.clear();
    halt();
    savedDevPitch = pitch;
    savedDevZoom = zoom;
    devMode = true;
    devLayer = "buildings";
    devTool = "select";
    draggingEdit = false;
    dragPointerId = null;
    hooks.onDevChange?.(true);
    hooks.onDevSelection?.();
    emitHud();
  }

  function exitDevMode(): void {
    if (!devMode) return;
    devMode = false;
    draggingEdit = false;
    dragPointerId = null;
    buildings.clearSelection();
    trees.clearSelection();
    buildings.flushUploads();
    trees.flushUploads();
    undoStack.length = 0;
    // Keep Top view pitch when exiting Dev; otherwise restore the pre-Dev look.
    if (!topView) pitch = clamp(savedDevPitch, -LIM, LIM);
    zoom = savedDevZoom;
    halt();
    hooks.onDevChange?.(false);
    hooks.onDevSelection?.();
    emitHud();
  }

  function notifySelection(): void {
    hooks.onDevSelection?.();
  }

  const looking = new Set<number>();
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
    keys.add(e.code);
    if (e.repeat) return;
    if (devMode) return;
    if (e.code === "KeyN") next();
    if (e.code === "KeyL") cycleLight();
    if (e.code === "KeyM") toggleMute();
  };
  const onKeyUp = (e: KeyboardEvent) => keys.delete(e.code);
  const onBlur = () => keys.clear();
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.ctrlKey || devMode) {
      zoom = clamp(zoom * Math.exp(-e.deltaY * 0.01), 0.5, 6);
      return;
    }
    nudgeCruise(-Math.sign(e.deltaY));
  };
  const onMouseMove = (e: MouseEvent) => {
    if (devMode) return;
    if (document.pointerLockElement !== canvas) return;
    touch.lookX += e.movementX;
    touch.lookY += e.movementY;
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    engage();
    if (devMode) {
      const hit = groundAtClient(e.clientX, e.clientY);
      if (!hit) return;
      if (devTool === "add") {
        pushUndo();
        if (devLayer === "buildings") {
          const slot = buildings.addAt(hit.x, hit.z);
          if (slot < 0) {
            undoStack.pop();
            return;
          }
        } else {
          const id = trees.addAt(hit.x, hit.z, devTreeKind);
          if (!id) {
            undoStack.pop();
            return;
          }
        }
        persistSession();
        notifySelection();
        return;
      }
      if (devLayer === "buildings") {
        trees.clearSelection();
        const slot = buildings.pickAt(hit.x, hit.z);
        if (slot >= 0) {
          buildings.selectSlot(slot);
          draggingEdit = true;
          dragMoved = false;
          dragUndoPushed = false;
          dragPointerId = e.pointerId;
          canvas.setPointerCapture(e.pointerId);
        } else {
          buildings.clearSelection();
        }
      } else {
        buildings.clearSelection();
        const id = trees.pickAt(hit.x, hit.z);
        if (id) {
          trees.selectId(id);
          draggingEdit = true;
          dragMoved = false;
          dragUndoPushed = false;
          dragPointerId = e.pointerId;
          canvas.setPointerCapture(e.pointerId);
        } else {
          trees.clearSelection();
        }
      }
      notifySelection();
      return;
    }
    looking.add(e.pointerId);
    if (e.pointerType === "mouse") {
      const lock = canvas.requestPointerLock();
      void lock?.catch(() => {});
    }
  };
  const onPointerMove = (e: PointerEvent) => {
    if (devMode) {
      if (!draggingEdit || dragPointerId !== e.pointerId) return;
      const hit = groundAtClient(e.clientX, e.clientY);
      if (!hit) return;
      if (!dragUndoPushed) {
        pushUndo();
        dragUndoPushed = true;
      }
      dragMoved = true;
      // Proxy-only update — no full InstancedMesh buffer upload while dragging.
      if (devLayer === "buildings") buildings.moveSelected(hit.x, hit.z);
      else trees.moveSelected(hit.x, hit.z);
      return;
    }
    if (pinching) return;
    if (document.pointerLockElement === canvas) return;
    if (!looking.has(e.pointerId)) return;
    touch.lookX += e.movementX;
    touch.lookY += e.movementY;
  };
  const onPointerUp = (e: PointerEvent) => {
    if (devMode && dragPointerId === e.pointerId) {
      draggingEdit = false;
      dragPointerId = null;
      if (dragMoved) {
        if (devLayer === "buildings") buildings.commitSelected();
        else trees.commitSelected();
        persistSession();
      } else if (dragUndoPushed) {
        undoStack.pop();
      }
      dragMoved = false;
      dragUndoPushed = false;
      notifySelection();
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
      return;
    }
    looking.delete(e.pointerId);
  };
  const viewFingers = (list: TouchList) => {
    const out: Touch[] = [];
    for (let i = 0; i < list.length; i++) {
      const finger = list[i];
      if (!finger) continue;
      const el = finger.target as Element | null;
      if (el?.closest("button, .stick, .pad, .dev-panel, .dev-chip")) continue;
      out.push(finger);
    }
    return out;
  };
  const spanOf = (fingers: Touch[]) => {
    const a = fingers[0];
    const b = fingers[1];
    if (!a || !b) return 0;
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  };
  const onTouchStart = (e: TouchEvent) => {
    const fingers = viewFingers(e.touches);
    if (fingers.length < 2) return;
    pinching = true;
    pinchDist = spanOf(fingers);
    touch.lookX = 0;
    touch.lookY = 0;
    engage();
  };
  const onTouchMove = (e: TouchEvent) => {
    const fingers = viewFingers(e.touches);
    if (fingers.length < 2) return;
    e.preventDefault();
    pinching = true;
    const d = spanOf(fingers);
    if (pinchDist > 12 && d > 12) zoom = clamp(zoom * (d / pinchDist), 0.5, 6);
    pinchDist = d;
    touch.lookX = 0;
    touch.lookY = 0;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const fingers = viewFingers(e.touches);
    if (fingers.length >= 2) {
      pinching = true;
      pinchDist = spanOf(fingers);
      return;
    }
    pinching = false;
    pinchDist = 0;
    touch.lookX = 0;
    touch.lookY = 0;
  };
  const onContext = (e: Event) => e.preventDefault();

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("mousemove", onMouseMove);
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  window.addEventListener("touchstart", onTouchStart, { passive: true });
  window.addEventListener("touchmove", onTouchMove, { passive: false });
  window.addEventListener("touchend", onTouchEnd);
  window.addEventListener("touchcancel", onTouchEnd);
  canvas.addEventListener("contextmenu", onContext);

  const resize = () => {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    if (w < 2 || h < 2) return;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    hudCam.aspect = w / h;
    hudCam.updateProjectionMatrix();
  };
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  window.__flyMem = {
    buildingInstanceBytes: buildings.instanceBufferBytes + trees.instanceBufferBytes,
    undoDepth: () => undoStack.length,
    selected: () => buildings.getSelected()?.slot ?? -1,
  };
  if (import.meta.env.DEV) {
    window.__controlsTest = {
      getYaw: () => yaw,
      getSpeed: () => vel.length(),
      getPosition: () => ({ x: pos.x, y: pos.y, z: pos.z }),
      setKeys: (codes: string[]) => {
        qa = new Set(codes);
      },
    };
  }

  const timer = new THREE.Timer();
  timer.connect(document);
  const tmp = new THREE.Vector3();
  renderer.setAnimationLoop(() => {
    if (stopped) return;
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.05);
    const elapsed = timer.getElapsed();

    const mx = pinching || devMode ? 0 : touch.lookX;
    const my = pinching || devMode ? 0 : touch.lookY;
    touch.lookX = 0;
    touch.lookY = 0;

    let strafe = 0;
    if (blend) {
      blend.t += dt;
      const u = smooth01(Math.min(1, blend.t / blend.dur));
      pos.lerpVectors(blend.from, blend.to, u);
      yaw = lerpAngle(blend.yaw0, blend.yaw1, u);
      pitch = blend.pitch0 + (blend.pitch1 - blend.pitch0) * u;
      vel.set(0, 0, 0);
      if (blend.t >= blend.dur) blend = null;
    } else if (devMode) {
      // Keep the overhead edit view steady; pan with the stick only.
      forward.set(-Math.sin(yaw), 0, -Math.cos(yaw));
      right.set(Math.cos(yaw), 0, -Math.sin(yaw));
      const pan = 38;
      pos.x += (touch.ax * right.x + touch.ay * forward.x) * pan * dt;
      pos.z += (touch.ax * right.z + touch.ay * forward.z) * pan * dt;
      if (touch.up !== 0) pos.y += touch.up * 28 * dt;
      vel.set(0, 0, 0);
    } else {
      yaw -= mx * 0.0012;
      const pitchLim = topView ? Math.abs(TOP_PITCH) : LIM;
      if (!pitchAnim) pitch = clamp(pitch - my * 0.00105, -pitchLim, LIM);
      forward.set(-Math.sin(yaw), 0, -Math.cos(yaw));
      right.set(Math.cos(yaw), 0, -Math.sin(yaw));
      let f = 0;
      let s = 0;
      let u = 0;
      if (held("KeyW") || held("ArrowUp")) f += 1;
      if (held("KeyS") || held("ArrowDown")) f -= 1;
      if (held("KeyD") || held("ArrowRight")) s += 1;
      if (held("KeyA") || held("ArrowLeft")) s -= 1;
      if (held("Space") || held("KeyQ")) u += 1;
      if (held("KeyC") || held("KeyE")) u -= 1;
      f = clamp(f + touch.ay, -1, 1);
      s = clamp(s + touch.ax, -1, 1);
      u = clamp(u + touch.up, -1, 1);
      const hasMove = Math.abs(f) > 0.08 || Math.abs(s) > 0.08 || Math.abs(u) > 0.08;
      if (hasMove) moveHold = Math.min(MOVE_RAMP_DUR, moveHold + dt);
      else moveHold = 0;
      const rampMul = MOVE_RAMP_MIN + (1 - MOVE_RAMP_MIN) * smooth01(moveHold / MOVE_RAMP_DUR);
      const follow = 1 - Math.exp(-4.5 * dt);
      smoothF += (f - smoothF) * follow;
      smoothS += (s - smoothS) * follow;
      strafe = smoothS;
      const boosting = held("ShiftLeft") || held("ShiftRight") || touch.boost;
      const maxSpeed = cruise * (boosting ? 1.85 : 1) * rampMul;
      wish.copy(forward).multiplyScalar(smoothF).addScaledVector(right, smoothS);
      const hLen = Math.hypot(wish.x, wish.z);
      if (hLen > 1) {
        wish.x /= hLen;
        wish.z /= hLen;
      }
      wish.y = u * 0.85;
      wish.multiplyScalar(maxSpeed);
      vel.lerp(wish, 1 - Math.exp(-2.1 * dt));
      if (u <= 0.05 && slopeAt(pos.x, pos.z) < 0.55) {
        const step = 18;
        const gx = terrainHeight(pos.x + step, pos.z) - terrainHeight(pos.x - step, pos.z);
        const gz = terrainHeight(pos.x, pos.z + step) - terrainHeight(pos.x, pos.z - step);
        const glen = Math.hypot(gx, gz);
        if (glen > 6) {
          const nx = gx / glen;
          const nz = gz / glen;
          const into = vel.x * nx + vel.z * nz;
          if (into > 0) {
            vel.x -= into * nx;
            vel.z -= into * nz;
          }
        }
      }
      pos.addScaledVector(vel, dt);
    }

    if (pitchAnim) {
      pitchAnim.t += dt;
      const u = smooth01(Math.min(1, pitchAnim.t / pitchAnim.dur));
      pitch = pitchAnim.from + (pitchAnim.to - pitchAnim.from) * u;
      if (pitchAnim.t >= pitchAnim.dur) pitchAnim = null;
    }

    const pushed = constrainFlight(pos.x, pos.y, pos.z);
    if (pushed.y > pos.y + 0.01 && vel.y < 0) vel.y = 0;
    if (Math.abs(pushed.x - pos.x) > 0.05) vel.x *= 0.2;
    if (Math.abs(pushed.z - pos.z) > 0.05) vel.z *= 0.2;
    pos.set(pushed.x, pushed.y, pushed.z);

    const yawDelta = blend ? 0 : -mx * 0.0012;
    const targetBank = blend ? 0 : clamp(-strafe * 0.07 + (yawDelta / Math.max(dt, 0.016)) * 0.08, -0.16, 0.16);
    bank += (targetBank - bank) * (1 - Math.exp(-6 * dt));
    rig.position.copy(pos);
    rig.rotation.y = yaw;
    bankPivot.rotation.z = bank;
    bankPivot.position.y = Math.sin(elapsed * 1.4) * 0.02;
    camera.rotation.x = pitch;
    const boosting = held("ShiftLeft") || held("ShiftRight") || touch.boost;
    const targetFov = 64 / zoom + (boosting && !blend ? 6 : 0);
    fov += (targetFov - fov) * (1 - Math.exp(-8 * dt));
    if (Math.abs(camera.fov - fov) > 0.04) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    sky.position.copy(pos);
    const spin = elapsed * (boosting ? 46 : 26);
    for (let i = 0; i < rotors.length; i++) rotors[i]!.rotation.y = i % 2 ? -spin : spin;
    for (const c of cloudBases) {
      c.mesh.position.x = c.x + Math.sin(elapsed * 0.02 + c.phase) * 80;
    }
    for (let i = 0; i < labels.length; i++) {
      const s = labels[i]!;
      const d = tmp.copy(s.position).sub(pos).length();
      const sc = clamp(d * 0.026, 22, 380);
      s.scale.set(sc * 3.1, sc, 1);
      const mat = s.material as THREE.SpriteMaterial;
      const near = clamp((d - 80) / 240, 0, 1);
      const far = clamp(1.05 - d / 14000, 0, 1);
      mat.opacity = near * far * 0.82;
    }

    roadLabelT += dt;
    if (roadLabelT > 0.22) {
      roadLabelT = 0;
      refreshRoadLabels();
    }
    for (let i = 0; i < roadSlots.length; i++) {
      const slot = roadSlots[i]!;
      if (!slot.sprite.visible) continue;
      const d = tmp.copy(slot.sprite.position).sub(pos).length();
      const sc = clamp(d * 0.018, 18, 96);
      const aspect = slot.mat.map
        ? (slot.mat.map.image as HTMLCanvasElement).width /
          Math.max(1, (slot.mat.map.image as HTMLCanvasElement).height)
        : 6;
      slot.sprite.scale.set(sc * aspect * 0.92, sc, 1);
      const near = clamp((d - 55) / 140, 0, 1);
      const far = clamp(1.02 - d / Math.max(900, ROAD_RANGE[slot.rank]! * 1.05), 0, 1);
      slot.mat.opacity = near * far * 0.74;
    }

    hudT += dt;
    if (hudT > 0.1) {
      hudT = 0;
      emitHud();
    }
    audioT += dt;
    if (audioT > 0.18) {
      audioT = 0;
      // No major falls in Idyllwild — keep creek ambience distant.
      let nearWater = 4000;
      if (FALLS.length > 0) {
        for (const span of FALLS) {
          nearWater = Math.min(
            nearWater,
            Math.hypot(pos.x - span.foot[0], pos.y - span.foot[1], pos.z - span.foot[2]),
          );
        }
      } else if (RIVER.length > 0) {
        const mid = RIVER[Math.floor(RIVER.length / 2)]!;
        nearWater = Math.hypot(pos.x - mid.x, pos.z - mid.z);
      }
      audio.update(vel.length(), nearWater);
    }
    renderer.autoClear = false;
    renderer.clear();
    renderer.render(scene, camera);
    renderer.clearDepth();
    renderer.render(hudScene, hudCam);
  });

  emitHud();
  window.__flyReady = true;

  return {
    dispose() {
      stopped = true;
      renderer.setAnimationLoop(null);
      timer.dispose();
      ro.disconnect();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("mousemove", onMouseMove);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      canvas.removeEventListener("contextmenu", onContext);
      buildings.dispose();
      trees.dispose();
      pine.dispose();
      pineMat.dispose();
      audio.dispose();
      satTex.dispose();
      rockTex.dispose();
      pineTex.dispose();
      cloudTex.dispose();
      for (const tex of roadTexCache.values()) tex.dispose();
      roadTexCache.clear();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      });
      renderer.dispose();
      if (import.meta.env.DEV && window.__controlsTest) delete window.__controlsTest;
      delete window.__flyMem;
    },
    engage,
    next,
    goTo,
    savePlace,
    removePlace,
    cycleLight,
    toggleMute,
    toggleTopView,
    isTopView: () => topView,
    nudgeCruise,
    halt,
    enterDevMode,
    exitDevMode,
    isDevMode: () => devMode,
    setDevLayer(layer) {
      if (devLayer === layer) return;
      buildings.clearSelection();
      trees.clearSelection();
      devLayer = layer;
      notifySelection();
    },
    getDevLayer: () => devLayer,
    setDevTool(tool) {
      devTool = tool;
    },
    getDevTool: () => devTool,
    setDevTreeKind(kind) {
      devTreeKind = kind;
      const t = trees.getSelected();
      if (t && t.kind !== kind) {
        pushUndo();
        trees.setSelectedKind(kind);
        persistSession();
      }
      notifySelection();
    },
    getDevTreeKind: () => devTreeKind,
    rotateSelected(deltaRad) {
      if (devLayer === "buildings") {
        if (!buildings.getSelected()) return;
        pushUndo();
        buildings.rotateSelected(deltaRad);
      } else {
        if (!trees.getSelected()) return;
        pushUndo();
        trees.rotateSelected(deltaRad);
      }
      persistSession();
    },
    resizeSelected(dw, dd, dh) {
      if (devLayer === "buildings") {
        if (!buildings.getSelected()) return;
        pushUndo();
        buildings.resizeSelected(dw, dd, dh);
      } else {
        if (!trees.getSelected()) return;
        pushUndo();
        trees.resizeSelected(dh !== 0 ? dh : dw);
      }
      persistSession();
    },
    deleteSelected() {
      if (devLayer === "buildings") {
        if (!buildings.getSelected()) return;
        pushUndo();
        buildings.deleteSelected();
      } else {
        if (!trees.getSelected()) return;
        pushUndo();
        trees.deleteSelected();
      }
      persistSession();
    },
    undoDevEdit() {
      const prev = undoStack.pop();
      if (!prev) return;
      sessionEdits = prev;
      applySessionEdits(sessionEdits);
      saveLocalBuildingEdits(sessionEdits);
      notifySelection();
    },
    resetBuildingEdits() {
      pushUndo();
      clearLocalBuildingEdits();
      sessionEdits = cloneBuildingEdits(bundledEdits);
      sessionEdits.places = bundledEdits.places.map((p) => cloneSavedPlace(p));
      applySessionEdits(sessionEdits);
      buildings.clearSelection();
      trees.clearSelection();
      notifySelection();
    },
    exportBuildingEdits() {
      return exportBuildingEditsJson(buildSendDoc());
    },
    getSendEditsFilename() {
      return formatEditsFilename();
    },
    markEditsSent() {
      const sent = lastSendDoc ?? buildSendDoc();
      sessionEdits = {
        ...composeEdits(),
        rev: sent.rev,
        exportedAt: sent.exportedAt,
        places: sessionEdits.places.map((p) => cloneSavedPlace(p)),
        dirty: false,
      };
      // Persist the sent rev without dirty so a matching published rev can clear.
      saveLocalBuildingEdits(sessionEdits);
    },
    getSelectedBuilding() {
      const b = buildings.getSelected();
      if (!b) return null;
      return {
        slot: b.slot,
        x: b.x,
        z: b.z,
        w: b.w,
        d: b.d,
        angle: b.angle,
        h: b.h,
        ...(b.kind === "canopy" ? { kind: "canopy" as const } : {}),
      };
    },
    getSelectedTree() {
      const t = trees.getSelected();
      if (!t) return null;
      return { id: t.id, x: t.x, z: t.z, s: t.s, kind: t.kind };
    },
  };
}

declare global {
  interface Window {
    __flyMem?: {
      buildingInstanceBytes: number;
      undoDepth: () => number;
      selected: () => number;
    };
    __flyReady?: boolean;
    __controlsTest?: {
      getYaw: () => number;
      getSpeed: () => number;
      getPosition: () => { x: number; y: number; z: number };
      setKeys: (codes: string[]) => void;
    };
  }
}
