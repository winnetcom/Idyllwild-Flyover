import * as THREE from "three";
import {
  MAX_ADDED_BUILDINGS,
  type BuildingEditsDoc,
  type LiveBuilding,
  buildLiveBuildings,
  liveToEdits,
} from "@/game/building-edits";
import { BUILDINGS, terrainHeight, type BuildingFootprint } from "@/game/terrain";

/** Raised pump-island slab thickness (m). Clearance uses pose `h`. */
const CANOPY_SLAB_H = 0.6;
const CANOPY_POST_W = 0.22;
const CANOPY_COLOR = 0xe6e6e0;
const CANOPY_POST_COLOR = 0xd0d0c8;
/** Post instances only for canopies from edits — keep GPU buffers tiny on phone. */
const MAX_CANOPY_POST_SLOTS = MAX_ADDED_BUILDINGS;
const POSTS_PER_CANOPY = 4;

function isCanopy(b: LiveBuilding): boolean {
  return b.kind === "canopy";
}

function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}

/** Deterministic hash for stable per-building variety. */
function buildingHash(i: number, x: number, z: number): number {
  let h = (Math.imul(i + 1, 374761393) ^ Math.imul(Math.floor(x * 12.9898), 127412617)) >>> 0;
  h = (h ^ Math.imul(Math.floor(z * 78.233), 917381)) >>> 0;
  return h;
}

/** Symmetric triangular gable prism: ridge along +Z, pitch across X, height +Y. */
function gableRoofGeo(): THREE.BufferGeometry {
  const pos = new Float32Array([
    -0.5, 0, -0.5, 0, 1, -0.5, -0.5, 0, 0.5, 0, 1, 0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, 0, 1, -0.5, 0, 1,
    0.5, -0.5, 0, -0.5, 0.5, 0, -0.5, 0, 1, -0.5, -0.5, 0, 0.5, 0, 1, 0.5, 0.5, 0, 0.5,
  ]);
  const uv = new Float32Array([
    0, 0, 0.5, 1, 1, 0, 0.5, 1, 0, 0, 1, 0, 0.5, 1, 0.5, 1, 0, 0, 1, 0, 0.5, 1, 0, 0, 0.5, 1, 1, 0,
  ]);
  const idx = [0, 2, 1, 1, 2, 3, 4, 6, 5, 6, 7, 5, 8, 10, 9, 11, 13, 12];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function makeWallTex(): THREE.CanvasTexture {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = s;
  c.height = s;
  const g = c.getContext("2d")!;
  g.fillStyle = "#c4a078";
  g.fillRect(0, 0, s, s);
  const plankH = 14;
  for (let y = 0; y < s; y += plankH) {
    const shade = 0.92 + ((y * 17) % 7) * 0.012;
    g.fillStyle = `rgb(${Math.floor(196 * shade)},${Math.floor(160 * shade)},${Math.floor(120 * shade)})`;
    g.fillRect(0, y, s, plankH - 1);
    g.fillStyle = "rgba(60,40,24,0.28)";
    g.fillRect(0, y + plankH - 1, s, 1);
    g.fillStyle = "rgba(90,60,35,0.06)";
    for (let x = 4; x < s; x += 18 + (y % 5)) {
      g.fillRect(x, y + 2, 1, plankH - 4);
    }
  }
  g.fillStyle = "#a88860";
  g.fillRect(0, 0, 10, s);
  g.fillRect(s - 10, 0, 10, s);
  g.fillRect(0, 0, s, 8);
  g.fillStyle = "rgba(40,28,16,0.35)";
  g.fillRect(9, 0, 1, s);
  g.fillRect(s - 10, 0, 1, s);

  const drawWindow = (wx: number, wy: number, ww: number, wh: number, lit: boolean) => {
    g.fillStyle = "#5a4a38";
    g.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);
    g.fillStyle = lit ? "#d4a86a" : "#1a2830";
    g.fillRect(wx, wy, ww, wh);
    if (lit) {
      g.fillStyle = "rgba(255,220,150,0.35)";
      g.fillRect(wx, wy, ww, wh);
    } else {
      g.fillStyle = "rgba(120,160,180,0.18)";
      g.fillRect(wx + 2, wy + 2, ww * 0.35, wh * 0.4);
    }
    g.strokeStyle = "#3a3028";
    g.lineWidth = 2;
    g.strokeRect(wx, wy, ww, wh);
    g.beginPath();
    g.moveTo(wx + ww / 2, wy);
    g.lineTo(wx + ww / 2, wy + wh);
    g.moveTo(wx, wy + wh / 2);
    g.lineTo(wx + ww, wy + wh / 2);
    g.stroke();
  };
  drawWindow(36, 28, 44, 48, false);
  drawWindow(176, 28, 44, 48, true);
  drawWindow(36, 140, 40, 52, false);
  drawWindow(176, 148, 40, 44, false);
  g.fillStyle = "#4a3424";
  g.fillRect(108, 150, 40, 90);
  g.fillStyle = "#6a4a30";
  g.fillRect(112, 154, 32, 82);
  g.fillStyle = "#c9a45a";
  g.beginPath();
  g.arc(138, 196, 3, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "rgba(255,255,255,0.12)";
  g.fillRect(116, 160, 12, 20);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function makeRoofTex(): THREE.CanvasTexture {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = s;
  c.height = s;
  const g = c.getContext("2d")!;
  g.fillStyle = "#9a948c";
  g.fillRect(0, 0, s, s);
  const rowH = 12;
  for (let y = 0; y < s; y += rowH) {
    const odd = (y / rowH) % 2;
    for (let x = odd * 8; x < s; x += 16) {
      const v = 140 + ((x * 13 + y * 7) % 40);
      g.fillStyle = `rgb(${v},${v - 4},${v - 10})`;
      g.fillRect(x, y, 15, rowH - 1);
      g.fillStyle = "rgba(60,54,48,0.22)";
      g.fillRect(x, y + rowH - 1, 15, 1);
      g.fillRect(x + 14, y, 1, rowH);
    }
  }
  g.fillStyle = "rgba(160,168,158,0.45)";
  for (let x = 20; x < s; x += 48) {
    g.fillRect(x, 0, 2, s);
  }
  g.fillStyle = "rgba(50,46,40,0.35)";
  g.fillRect(0, 0, s, 6);
  g.fillRect(0, s - 6, s, 6);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function makePlinthTex(): THREE.CanvasTexture {
  const s = 128;
  const c = document.createElement("canvas");
  c.width = s;
  c.height = s;
  const g = c.getContext("2d")!;
  g.fillStyle = "#7a7368";
  g.fillRect(0, 0, s, s);
  const rowH = 16;
  for (let y = 0; y < s; y += rowH) {
    const odd = (y / rowH) % 2;
    let x = odd * -10;
    while (x < s) {
      const ww = 18 + ((x + y) % 5) * 3;
      const shade = 0.85 + (((x * 3 + y) % 9) * 0.025);
      g.fillStyle = `rgb(${Math.floor(118 * shade)},${Math.floor(110 * shade)},${Math.floor(98 * shade)})`;
      g.fillRect(x + 1, y + 1, ww - 2, rowH - 2);
      g.strokeStyle = "rgba(40,36,30,0.4)";
      g.strokeRect(x + 0.5, y + 0.5, ww - 1, rowH - 1);
      x += ww;
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

const EAVES = 0.45;
const WALL_COLORS = [0xb57a4a, 0x8f4a2a, 0xa89070, 0x7a8a6a, 0xe8dcc8, 0x8b3a3a];
const ROOF_COLORS = [0x8a8680, 0x5f8a68, 0x9a7350, 0x8890a0];

export type BuildingSystem = {
  capacity: number;
  baseCount: number;
  live: LiveBuilding[];
  selectedSlot: number;
  /** Approximate GPU instance-matrix bytes for the building meshes. */
  instanceBufferBytes: number;
  setFromEdits: (edits: BuildingEditsDoc) => void;
  toEdits: () => BuildingEditsDoc;
  selectSlot: (slot: number) => void;
  clearSelection: () => void;
  pickAt: (worldX: number, worldZ: number) => number;
  /** Drag path: updates CPU pose + proxy mesh only (no full instance upload). */
  moveSelected: (x: number, z: number) => void;
  /** Commit proxy back into the instanced buffers (one upload). */
  commitSelected: () => void;
  rotateSelected: (deltaRad: number) => void;
  resizeSelected: (dw: number, dd: number, dh: number) => void;
  setSelectedSize: (w: number, d: number, h: number) => void;
  addAt: (x: number, z: number) => number;
  deleteSelected: () => boolean;
  syncSlot: (slot: number) => void;
  syncAll: () => void;
  /** Force any debounced instance uploads to the GPU now. */
  flushUploads: () => void;
  getSelected: () => LiveBuilding | null;
  dispose: () => void;
};

type PoseParts = {
  floor: number;
  plinthH: number;
  roofH: number;
  acrossSpan: number;
  alongSpan: number;
  roofYaw: number;
  roofY: number;
  wallColor: number;
  roofColor: number;
  chim: { x: number; y: number; z: number; h: number } | null;
};

function poseParts(b: LiveBuilding, seed: number): PoseParts {
  const c = Math.cos(b.angle);
  const s = Math.sin(b.angle);
  const h = buildingHash(seed, b.x, b.z);
  const floor = terrainHeight(b.x, b.z) + 0.15;
  let cornerMin = floor;
  for (const [lx, lz] of [
    [-b.w * 0.5, -b.d * 0.5],
    [b.w * 0.5, -b.d * 0.5],
    [-b.w * 0.5, b.d * 0.5],
    [b.w * 0.5, b.d * 0.5],
  ] as const) {
    const wx = b.x + lx * c - lz * s;
    const wz = b.z + lx * s + lz * c;
    cornerMin = Math.min(cornerMin, terrainHeight(wx, wz));
  }
  const plinthH = clamp(floor - cornerMin + 0.55, 0.9, 8);
  const ridgeAlongW = b.w >= b.d;
  const across = ridgeAlongW ? b.d : b.w;
  const along = ridgeAlongW ? b.w : b.d;
  const large = Math.min(b.w, b.d) > 20;
  const pitch = large ? 0.2 : 0.55;
  const roofH = clamp((across * 0.5 + EAVES) * pitch, large ? 0.7 : 1.35, large ? 2.0 : 4.2);
  const acrossSpan = across + EAVES * 2;
  const alongSpan = along + EAVES * 2;
  const roofYaw = b.angle + (ridgeAlongW ? Math.PI / 2 : 0);
  const roofY = floor + b.h;
  // Canopies never get chimneys; keep residential cabins only.
  const residential = !isCanopy(b) && b.w <= 22 && b.d <= 22 && h % 100 < 45;
  let chim: PoseParts["chim"] = null;
  if (residential) {
    const side = (h >>> 5) & 1 ? 1 : -1;
    const alongT = (((h >>> 7) % 100) / 100 - 0.5) * along * 0.45;
    const acrossT = side * across * 0.12;
    const localX = ridgeAlongW ? alongT : acrossT;
    const localZ = ridgeAlongW ? acrossT : alongT;
    chim = {
      x: b.x + localX * c - localZ * s,
      y: roofY + roofH * 0.28,
      z: b.z + localX * s + localZ * c,
      h: 2.2 + ((h >>> 9) % 5) * 0.2,
    };
  }
  return {
    floor,
    plinthH,
    roofH,
    acrossSpan,
    alongSpan,
    roofYaw,
    roofY,
    wallColor: WALL_COLORS[h % WALL_COLORS.length]!,
    roofColor: ROOF_COLORS[(h >>> 3) % ROOF_COLORS.length]!,
    chim,
  };
}

/** Real OSM cabin / village footprints seated on mountain terrain, editable in Dev mode. */
export function createBuildingSystem(scene: THREE.Scene, initialEdits: BuildingEditsDoc): BuildingSystem {
  const base = BUILDINGS;
  const baseCount = base.length;
  const capacity = baseCount + MAX_ADDED_BUILDINGS;

  const wallGeo = new THREE.BoxGeometry(1, 1, 1);
  wallGeo.translate(0, 0.5, 0);
  const plinthGeo = new THREE.BoxGeometry(1, 1, 1);
  plinthGeo.translate(0, 0.5, 0);
  const roofGeo = gableRoofGeo();
  const fasciaGeo = new THREE.BoxGeometry(1, 1, 1);
  fasciaGeo.translate(0, 0.5, 0);
  const chimneyGeo = new THREE.BoxGeometry(1, 1, 1);
  chimneyGeo.translate(0, 0.5, 0);
  const postGeo = new THREE.BoxGeometry(1, 1, 1);
  postGeo.translate(0, 0.5, 0);

  const wallTex = makeWallTex();
  const roofTex = makeRoofTex();
  const plinthTex = makePlinthTex();

  const wallMat = new THREE.MeshLambertMaterial({ map: wallTex, color: 0xffffff });
  const plinthMat = new THREE.MeshLambertMaterial({ map: plinthTex, color: 0xffffff });
  const roofMat = new THREE.MeshLambertMaterial({
    map: roofTex,
    color: 0xffffff,
    emissive: 0x5a564e,
    emissiveMap: roofTex,
    emissiveIntensity: 0.35,
  });
  const fasciaMat = new THREE.MeshLambertMaterial({ color: 0x1a1510 });
  const chimneyMat = new THREE.MeshLambertMaterial({ map: plinthTex, color: 0xb0a898 });
  const canopySlabMat = new THREE.MeshLambertMaterial({ color: CANOPY_COLOR });
  const postMat = new THREE.MeshLambertMaterial({ color: CANOPY_POST_COLOR });

  // Sparse chimneys — same policy as main (not one slot per building).
  const chimneyOf = new Int32Array(capacity).fill(-1);
  let chimneyN = 0;
  for (let i = 0; i < baseCount; i++) {
    const b = base[i]!;
    const h = buildingHash(i, b.x, b.z);
    if (b.w <= 22 && b.d <= 22 && h % 100 < 45) {
      chimneyOf[i] = chimneyN++;
    }
  }
  // A few slots for added cabins that earn a chimney.
  const chimneyCap = chimneyN + MAX_ADDED_BUILDINGS;
  const freeChimneys: number[] = [];
  for (let i = chimneyN; i < chimneyCap; i++) freeChimneys.push(i);

  const walls = new THREE.InstancedMesh(wallGeo, wallMat, capacity);
  const plinths = new THREE.InstancedMesh(plinthGeo, plinthMat, capacity);
  const roofs = new THREE.InstancedMesh(roofGeo, roofMat, capacity);
  const ridges = new THREE.InstancedMesh(fasciaGeo, fasciaMat, capacity);
  const eavesL = new THREE.InstancedMesh(fasciaGeo, fasciaMat, capacity);
  const eavesR = new THREE.InstancedMesh(fasciaGeo, fasciaMat, capacity);
  const chimneys = new THREE.InstancedMesh(chimneyGeo, chimneyMat, Math.max(1, chimneyCap));
  // Separate untextured slab mesh so canopies stay white (shared wallMat has wood UVs).
  const canopySlabs = new THREE.InstancedMesh(wallGeo, canopySlabMat, MAX_CANOPY_POST_SLOTS);
  const posts = new THREE.InstancedMesh(postGeo, postMat, Math.max(1, MAX_CANOPY_POST_SLOTS * POSTS_PER_CANOPY));
  const canopyOf = new Int32Array(capacity).fill(-1);
  const freeCanopies: number[] = [];
  for (let i = 0; i < MAX_CANOPY_POST_SLOTS; i++) freeCanopies.push(i);
  canopySlabs.count = 0;
  posts.count = 0;

  // Draw only the base range (+ active adds bump this). Avoids submitting empty add slots.
  let drawCount = baseCount;
  walls.count = drawCount;
  plinths.count = drawCount;
  roofs.count = drawCount;
  ridges.count = drawCount;
  eavesL.count = drawCount;
  eavesR.count = drawCount;
  chimneys.count = Math.max(1, chimneyN);

  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);

  // Selection highlight + lightweight proxy so drags do not re-upload all instance buffers.
  const highlightGeo = new THREE.BoxGeometry(1, 1, 1);
  const highlight = new THREE.Mesh(
    highlightGeo,
    new THREE.MeshBasicMaterial({
      color: 0xffd24a,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
    }),
  );
  highlight.visible = false;
  highlight.frustumCulled = false;
  highlight.renderOrder = 3;
  const highlightEdge = new THREE.LineSegments(
    new THREE.EdgesGeometry(highlightGeo),
    new THREE.LineBasicMaterial({ color: 0xfff1a8 }),
  );
  highlightEdge.frustumCulled = false;
  highlight.add(highlightEdge);

  const proxy = new THREE.Group();
  proxy.visible = false;
  proxy.frustumCulled = false;
  proxy.renderOrder = 4;
  const proxyWall = new THREE.Mesh(wallGeo, wallMat.clone());
  const proxyPlinth = new THREE.Mesh(plinthGeo, plinthMat.clone());
  const proxyRoof = new THREE.Mesh(roofGeo, roofMat.clone());
  const proxyRidge = new THREE.Mesh(fasciaGeo, fasciaMat.clone());
  const proxyEaveL = new THREE.Mesh(fasciaGeo, fasciaMat.clone());
  const proxyEaveR = new THREE.Mesh(fasciaGeo, fasciaMat.clone());
  const proxyChimney = new THREE.Mesh(chimneyGeo, chimneyMat.clone());
  proxyChimney.visible = false;
  const proxyCanopySlab = new THREE.Mesh(wallGeo, canopySlabMat.clone());
  proxyCanopySlab.visible = false;
  const proxyPosts: THREE.Mesh[] = [];
  for (let i = 0; i < POSTS_PER_CANOPY; i++) {
    const m = new THREE.Mesh(postGeo, postMat.clone());
    m.visible = false;
    proxyPosts.push(m);
  }
  for (const mesh of [
    proxyWall,
    proxyPlinth,
    proxyRoof,
    proxyRidge,
    proxyEaveL,
    proxyEaveR,
    proxyChimney,
    proxyCanopySlab,
    ...proxyPosts,
  ]) {
    const mat = mesh.material as THREE.Material;
    mat.depthTest = false;
    mat.depthWrite = false;
  }
  proxy.add(proxyPlinth, proxyWall, proxyRoof, proxyRidge, proxyEaveL, proxyEaveR, proxyChimney, proxyCanopySlab, ...proxyPosts);

  let live: LiveBuilding[] = [];
  let selectedSlot = -1;
  /** When true, drag proxy is shown on top; instance buffer uploads wait for commit. */
  let proxyActive = false;
  const bySlot = new Map<number, LiveBuilding>();
  let markTimer = 0;
  let markPending = false;

  const instanceBufferBytes =
    capacity * 64 * 6 + // walls/plinths/roofs/ridges/eavesL/eavesR
    Math.max(1, chimneyCap) * 64 +
    MAX_CANOPY_POST_SLOTS * 64 + // canopy slabs
    Math.max(1, MAX_CANOPY_POST_SLOTS * POSTS_PER_CANOPY) * 64 +
    capacity * 12 * 2; // wall + roof instance colors

  function refreshDrawCount(): void {
    let maxSlot = baseCount - 1;
    for (const b of live) {
      if (b.baseIndex < 0 && b.active) maxSlot = Math.max(maxSlot, b.slot);
    }
    drawCount = Math.max(baseCount, maxSlot + 1);
    walls.count = drawCount;
    plinths.count = drawCount;
    roofs.count = drawCount;
    ridges.count = drawCount;
    eavesL.count = drawCount;
    eavesR.count = drawCount;
  }

  function releaseCanopySlot(slot: number): void {
    const ci = canopyOf[slot]!;
    if (ci < 0) return;
    canopySlabs.setMatrixAt(ci, zero);
    for (let p = 0; p < POSTS_PER_CANOPY; p++) {
      posts.setMatrixAt(ci * POSTS_PER_CANOPY + p, zero);
    }
    freeCanopies.push(ci);
    canopyOf[slot] = -1;
  }

  function ensureCanopySlot(slot: number, wants: boolean): number {
    let ci = canopyOf[slot]!;
    if (wants) {
      if (ci < 0) {
        ci = freeCanopies.pop() ?? -1;
        canopyOf[slot] = ci;
        if (ci >= 0) {
          canopySlabs.count = Math.max(canopySlabs.count, ci + 1);
          posts.count = Math.max(posts.count, (ci + 1) * POSTS_PER_CANOPY);
        }
      }
      return ci;
    }
    releaseCanopySlot(slot);
    return -1;
  }

  function hideSlot(slot: number): void {
    walls.setMatrixAt(slot, zero);
    plinths.setMatrixAt(slot, zero);
    roofs.setMatrixAt(slot, zero);
    ridges.setMatrixAt(slot, zero);
    eavesL.setMatrixAt(slot, zero);
    eavesR.setMatrixAt(slot, zero);
    const ci = chimneyOf[slot]!;
    if (ci >= 0) chimneys.setMatrixAt(ci, zero);
    const canopyI = canopyOf[slot]!;
    if (canopyI >= 0) {
      canopySlabs.setMatrixAt(canopyI, zero);
      for (let p = 0; p < POSTS_PER_CANOPY; p++) {
        posts.setMatrixAt(canopyI * POSTS_PER_CANOPY + p, zero);
      }
    }
  }

  function ensureChimneySlot(slot: number, wants: boolean): number {
    let ci = chimneyOf[slot]!;
    if (wants) {
      if (ci < 0) {
        ci = freeChimneys.pop() ?? -1;
        chimneyOf[slot] = ci;
        if (ci >= 0) chimneys.count = Math.max(chimneys.count, ci + 1);
      }
      return ci;
    }
    if (ci >= 0) {
      chimneys.setMatrixAt(ci, zero);
      freeChimneys.push(ci);
      chimneyOf[slot] = -1;
    }
    return -1;
  }

  function writeSlot(b: LiveBuilding): void {
    const slot = b.slot;
    if (!b.active || (proxyActive && slot === selectedSlot)) {
      hideSlot(slot);
      return;
    }
    const seed = b.baseIndex >= 0 ? b.baseIndex : baseCount + (slot - baseCount);
    const p = poseParts(b, seed);

    if (isCanopy(b)) {
      // Flat white slab on corner posts; pose.h is underside clearance.
      walls.setMatrixAt(slot, zero);
      plinths.setMatrixAt(slot, zero);
      roofs.setMatrixAt(slot, zero);
      ridges.setMatrixAt(slot, zero);
      eavesL.setMatrixAt(slot, zero);
      eavesR.setMatrixAt(slot, zero);
      ensureChimneySlot(slot, false);

      const clearance = clamp(b.h, 2.5, 12);
      const slabY = p.floor + clearance;
      const canopyI = ensureCanopySlot(slot, true);
      if (canopyI >= 0) {
        dummy.position.set(b.x, slabY, b.z);
        dummy.rotation.set(0, b.angle, 0);
        dummy.scale.set(b.w, CANOPY_SLAB_H, b.d);
        dummy.updateMatrix();
        canopySlabs.setMatrixAt(canopyI, dummy.matrix);

        const c = Math.cos(b.angle);
        const s = Math.sin(b.angle);
        const insetX = Math.max(0.4, b.w * 0.5 - 0.35);
        const insetZ = Math.max(0.4, b.d * 0.5 - 0.35);
        let pi = 0;
        for (const [lx, lz] of [
          [-insetX, -insetZ],
          [insetX, -insetZ],
          [-insetX, insetZ],
          [insetX, insetZ],
        ] as const) {
          const wx = b.x + lx * c - lz * s;
          const wz = b.z + lx * s + lz * c;
          dummy.position.set(wx, p.floor, wz);
          dummy.rotation.set(0, b.angle, 0);
          dummy.scale.set(CANOPY_POST_W, clearance, CANOPY_POST_W);
          dummy.updateMatrix();
          posts.setMatrixAt(canopyI * POSTS_PER_CANOPY + pi, dummy.matrix);
          pi += 1;
        }
      }
      return;
    }

    ensureCanopySlot(slot, false);

    dummy.position.set(b.x, p.floor, b.z);
    dummy.rotation.set(0, b.angle, 0);
    dummy.scale.set(b.w, b.h, b.d);
    dummy.updateMatrix();
    walls.setMatrixAt(slot, dummy.matrix);
    tint.setHex(p.wallColor);
    walls.setColorAt(slot, tint);

    dummy.position.set(b.x, p.floor - p.plinthH, b.z);
    dummy.rotation.set(0, b.angle, 0);
    dummy.scale.set(b.w + 1.1, p.plinthH, b.d + 1.1);
    dummy.updateMatrix();
    plinths.setMatrixAt(slot, dummy.matrix);

    dummy.position.set(b.x, p.roofY, b.z);
    dummy.rotation.set(0, p.roofYaw, 0);
    dummy.scale.set(p.acrossSpan, p.roofH, p.alongSpan);
    dummy.updateMatrix();
    roofs.setMatrixAt(slot, dummy.matrix);
    tint.setHex(p.roofColor);
    roofs.setColorAt(slot, tint);

    dummy.position.set(b.x, p.roofY + p.roofH - 0.04, b.z);
    dummy.rotation.set(0, p.roofYaw, 0);
    dummy.scale.set(0.14, 0.12, p.alongSpan + 0.08);
    dummy.updateMatrix();
    ridges.setMatrixAt(slot, dummy.matrix);

    const eaveLift = 0.08;
    const eaveOff = p.acrossSpan * 0.5;
    const eaveX = Math.cos(p.roofYaw) * eaveOff;
    const eaveZ = -Math.sin(p.roofYaw) * eaveOff;
    dummy.position.set(b.x - eaveX, p.roofY - eaveLift, b.z - eaveZ);
    dummy.rotation.set(0, p.roofYaw, 0);
    dummy.scale.set(0.12, 0.14, p.alongSpan + 0.06);
    dummy.updateMatrix();
    eavesL.setMatrixAt(slot, dummy.matrix);
    dummy.position.set(b.x + eaveX, p.roofY - eaveLift, b.z + eaveZ);
    dummy.updateMatrix();
    eavesR.setMatrixAt(slot, dummy.matrix);

    const ci = ensureChimneySlot(slot, Boolean(p.chim));
    if (ci >= 0 && p.chim) {
      dummy.position.set(p.chim.x, p.chim.y, p.chim.z);
      dummy.rotation.set(0, b.angle, 0);
      dummy.scale.set(0.7, p.chim.h, 0.85);
      dummy.updateMatrix();
      chimneys.setMatrixAt(ci, dummy.matrix);
    }
  }

  function flushMatrices(): void {
    markPending = false;
    if (markTimer) {
      window.clearTimeout(markTimer);
      markTimer = 0;
    }
    walls.instanceMatrix.needsUpdate = true;
    plinths.instanceMatrix.needsUpdate = true;
    roofs.instanceMatrix.needsUpdate = true;
    ridges.instanceMatrix.needsUpdate = true;
    eavesL.instanceMatrix.needsUpdate = true;
    eavesR.instanceMatrix.needsUpdate = true;
    chimneys.instanceMatrix.needsUpdate = true;
    canopySlabs.instanceMatrix.needsUpdate = true;
    posts.instanceMatrix.needsUpdate = true;
    if (walls.instanceColor) walls.instanceColor.needsUpdate = true;
    if (roofs.instanceColor) roofs.instanceColor.needsUpdate = true;
  }

  /** Coalesce GPU uploads — Dev edits write CPU buffers freely, upload at most ~4 Hz. */
  function markMatrices(): void {
    markPending = true;
    if (markTimer) return;
    markTimer = window.setTimeout(() => {
      markTimer = 0;
      if (markPending) flushMatrices();
    }, 250);
  }

  function markMatricesNow(): void {
    flushMatrices();
  }

  function layoutProxy(b: LiveBuilding): void {
    const seed = b.baseIndex >= 0 ? b.baseIndex : baseCount + (b.slot - baseCount);
    const p = poseParts(b, seed);

    if (isCanopy(b)) {
      const clearance = clamp(b.h, 2.5, 12);
      const slabY = p.floor + clearance;
      proxyWall.visible = false;
      proxyPlinth.visible = false;
      proxyRoof.visible = false;
      proxyRidge.visible = false;
      proxyEaveL.visible = false;
      proxyEaveR.visible = false;
      proxyChimney.visible = false;
      proxyCanopySlab.visible = true;
      proxyCanopySlab.position.set(b.x, slabY, b.z);
      proxyCanopySlab.rotation.set(0, b.angle, 0);
      proxyCanopySlab.scale.set(b.w, CANOPY_SLAB_H, b.d);

      const c = Math.cos(b.angle);
      const s = Math.sin(b.angle);
      const insetX = Math.max(0.4, b.w * 0.5 - 0.35);
      const insetZ = Math.max(0.4, b.d * 0.5 - 0.35);
      let i = 0;
      for (const [lx, lz] of [
        [-insetX, -insetZ],
        [insetX, -insetZ],
        [-insetX, insetZ],
        [insetX, insetZ],
      ] as const) {
        const post = proxyPosts[i]!;
        post.visible = true;
        post.position.set(b.x + lx * c - lz * s, p.floor, b.z + lx * s + lz * c);
        post.rotation.set(0, b.angle, 0);
        post.scale.set(CANOPY_POST_W, clearance, CANOPY_POST_W);
        i += 1;
      }

      highlight.visible = true;
      highlight.position.set(b.x, p.floor + (clearance + CANOPY_SLAB_H) * 0.5, b.z);
      highlight.rotation.set(0, b.angle, 0);
      highlight.scale.set(b.w + 1.2, clearance + CANOPY_SLAB_H + 0.6, b.d + 1.2);
      return;
    }

    proxyCanopySlab.visible = false;
    for (const post of proxyPosts) post.visible = false;
    proxyWall.visible = true;
    proxyPlinth.visible = true;
    proxyRoof.visible = true;
    proxyRidge.visible = true;
    proxyEaveL.visible = true;
    proxyEaveR.visible = true;

    proxyWall.position.set(b.x, p.floor, b.z);
    proxyWall.rotation.set(0, b.angle, 0);
    proxyWall.scale.set(b.w, b.h, b.d);
    (proxyWall.material as THREE.MeshLambertMaterial).color.setHex(p.wallColor);

    proxyPlinth.position.set(b.x, p.floor - p.plinthH, b.z);
    proxyPlinth.rotation.set(0, b.angle, 0);
    proxyPlinth.scale.set(b.w + 1.1, p.plinthH, b.d + 1.1);

    proxyRoof.position.set(b.x, p.roofY, b.z);
    proxyRoof.rotation.set(0, p.roofYaw, 0);
    proxyRoof.scale.set(p.acrossSpan, p.roofH, p.alongSpan);
    (proxyRoof.material as THREE.MeshLambertMaterial).color.setHex(p.roofColor);

    proxyRidge.position.set(b.x, p.roofY + p.roofH - 0.04, b.z);
    proxyRidge.rotation.set(0, p.roofYaw, 0);
    proxyRidge.scale.set(0.14, 0.12, p.alongSpan + 0.08);

    const eaveLift = 0.08;
    const eaveOff = p.acrossSpan * 0.5;
    const eaveX = Math.cos(p.roofYaw) * eaveOff;
    const eaveZ = -Math.sin(p.roofYaw) * eaveOff;
    proxyEaveL.position.set(b.x - eaveX, p.roofY - eaveLift, b.z - eaveZ);
    proxyEaveL.rotation.set(0, p.roofYaw, 0);
    proxyEaveL.scale.set(0.12, 0.14, p.alongSpan + 0.06);
    proxyEaveR.position.set(b.x + eaveX, p.roofY - eaveLift, b.z + eaveZ);
    proxyEaveR.rotation.set(0, p.roofYaw, 0);
    proxyEaveR.scale.set(0.12, 0.14, p.alongSpan + 0.06);

    if (p.chim) {
      proxyChimney.visible = true;
      proxyChimney.position.set(p.chim.x, p.chim.y, p.chim.z);
      proxyChimney.rotation.set(0, b.angle, 0);
      proxyChimney.scale.set(0.7, p.chim.h, 0.85);
    } else {
      proxyChimney.visible = false;
    }

    highlight.visible = true;
    highlight.position.set(b.x, p.floor + b.h * 0.5, b.z);
    highlight.rotation.set(0, b.angle, 0);
    highlight.scale.set(b.w + 1.2, b.h + 1.4, b.d + 1.2);
  }

  function showProxy(b: LiveBuilding): void {
    proxyActive = true;
    proxy.visible = true;
    // Do not hide/upload the instance mid-drag — the proxy draws on top
    // (depthTest false). One buffer upload happens in commitSelected.
    layoutProxy(b);
  }

  /** Highlight without hiding the instance — defer buffer upload until a drag starts. */
  function showHighlightOnly(b: LiveBuilding): void {
    proxyActive = false;
    proxy.visible = false;
    layoutProxy(b);
    proxy.visible = false;
    highlight.visible = true;
  }

  function hideProxy(): void {
    proxy.visible = false;
    proxyActive = false;
    highlight.visible = false;
  }

  function updateHighlight(): void {
    const b = bySlot.get(selectedSlot);
    if (!b || !b.active) {
      hideProxy();
      return;
    }
    if (proxyActive) layoutProxy(b);
    else showHighlightOnly(b);
  }

  function syncSlot(slot: number): void {
    const b = bySlot.get(slot);
    if (!b) hideSlot(slot);
    else writeSlot(b);
    markMatrices();
    if (slot === selectedSlot && b?.active) layoutProxy(b);
  }

  function syncAll(): void {
    for (let i = 0; i < capacity; i++) hideSlot(i);
    for (let i = 0; i < chimneyCap; i++) chimneys.setMatrixAt(i, zero);
    for (let i = 0; i < MAX_CANOPY_POST_SLOTS; i++) {
      canopySlabs.setMatrixAt(i, zero);
      for (let p = 0; p < POSTS_PER_CANOPY; p++) {
        posts.setMatrixAt(i * POSTS_PER_CANOPY + p, zero);
      }
    }
    refreshDrawCount();
    for (const b of live) writeSlot(b);
    markMatricesNow();
    walls.computeBoundingSphere();
    plinths.computeBoundingSphere();
    roofs.computeBoundingSphere();
    canopySlabs.computeBoundingSphere();
    posts.computeBoundingSphere();
    if (selectedSlot >= 0 && bySlot.get(selectedSlot)?.active) {
      showHighlightOnly(bySlot.get(selectedSlot)!);
    } else {
      hideProxy();
    }
  }

  function setFromEdits(edits: BuildingEditsDoc): void {
    // Reclaim added-building chimney / canopy slots before rebuilding.
    for (let i = baseCount; i < capacity; i++) {
      const ci = chimneyOf[i]!;
      if (ci >= 0) {
        freeChimneys.push(ci);
        chimneyOf[i] = -1;
      }
    }
    for (let i = 0; i < capacity; i++) {
      if (canopyOf[i]! >= 0) releaseCanopySlot(i);
    }
    chimneys.count = Math.max(1, chimneyN);
    canopySlabs.count = 0;
    posts.count = 0;
    live = buildLiveBuildings(base, edits, MAX_ADDED_BUILDINGS);
    bySlot.clear();
    for (const b of live) bySlot.set(b.slot, b);
    if (selectedSlot >= 0 && !bySlot.get(selectedSlot)?.active) selectedSlot = -1;
    syncAll();
  }

  function toEdits(): BuildingEditsDoc {
    return liveToEdits(base, live);
  }

  function selectSlot(slot: number): void {
    if (selectedSlot >= 0 && selectedSlot !== slot) {
      const wasProxy = proxyActive;
      const prev = bySlot.get(selectedSlot);
      hideProxy();
      // Flush a pending drag so the previous building lands before switching.
      if (wasProxy && prev?.active) {
        writeSlot(prev);
        markMatrices();
      }
    }
    selectedSlot = bySlot.get(slot)?.active ? slot : -1;
    updateHighlight();
  }

  function clearSelection(): void {
    if (selectedSlot < 0) return;
    const wasProxy = proxyActive;
    const prev = bySlot.get(selectedSlot);
    hideProxy();
    if (wasProxy && prev?.active) {
      writeSlot(prev);
      markMatrices();
    }
    selectedSlot = -1;
  }

  function getSelected(): LiveBuilding | null {
    const b = bySlot.get(selectedSlot);
    return b?.active ? b : null;
  }

  function pickAt(worldX: number, worldZ: number): number {
    let best = -1;
    let bestScore = Infinity;
    for (const b of live) {
      if (!b.active) continue;
      const dx = worldX - b.x;
      const dz = worldZ - b.z;
      const c = Math.cos(-b.angle);
      const s = Math.sin(-b.angle);
      const lx = dx * c - dz * s;
      const lz = dx * s + dz * c;
      const hw = b.w * 0.5 + 1.5;
      const hd = b.d * 0.5 + 1.5;
      if (Math.abs(lx) > hw || Math.abs(lz) > hd) continue;
      const score = (lx * lx) / (hw * hw) + (lz * lz) / (hd * hd);
      if (score < bestScore) {
        bestScore = score;
        best = b.slot;
      }
    }
    return best;
  }

  function moveSelected(x: number, z: number): void {
    const b = getSelected();
    if (!b) return;
    b.x = x;
    b.z = z;
    if (!proxyActive) showProxy(b);
    else layoutProxy(b);
  }

  function commitSelected(): void {
    const b = getSelected();
    if (!b) return;
    if (proxyActive) {
      writeSlot(b);
      markMatrices();
    }
    showHighlightOnly(b);
  }

  function rotateSelected(deltaRad: number): void {
    const b = getSelected();
    if (!b) return;
    b.angle += deltaRad;
    if (proxyActive) {
      hideProxy();
    }
    writeSlot(b);
    markMatrices();
    showHighlightOnly(b);
  }

  function resizeSelected(dw: number, dd: number, dh: number): void {
    const b = getSelected();
    if (!b) return;
    const hMin = isCanopy(b) ? 2.5 : 2;
    const hMax = isCanopy(b) ? 12 : 24;
    b.w = clamp(b.w + dw, 3, 80);
    b.d = clamp(b.d + dd, 3, 80);
    b.h = clamp(b.h + dh, hMin, hMax);
    if (proxyActive) hideProxy();
    writeSlot(b);
    markMatrices();
    showHighlightOnly(b);
  }

  function setSelectedSize(w: number, d: number, h: number): void {
    const b = getSelected();
    if (!b) return;
    const hMin = isCanopy(b) ? 2.5 : 2;
    const hMax = isCanopy(b) ? 12 : 24;
    b.w = clamp(w, 3, 80);
    b.d = clamp(d, 3, 80);
    b.h = clamp(h, hMin, hMax);
    if (proxyActive) hideProxy();
    writeSlot(b);
    markMatrices();
    showHighlightOnly(b);
  }

  function addAt(x: number, z: number): number {
    let usedAdds = 0;
    for (const b of live) if (b.baseIndex < 0 && b.active) usedAdds += 1;
    if (usedAdds >= MAX_ADDED_BUILDINGS) return -1;
    let slot = -1;
    for (let i = baseCount; i < capacity; i++) {
      const existing = bySlot.get(i);
      if (!existing || !existing.active) {
        slot = i;
        break;
      }
    }
    if (slot < 0) return -1;
    if (selectedSlot >= 0) clearSelection();
    const pose: LiveBuilding = {
      x,
      z,
      w: 10,
      d: 8,
      angle: 0,
      h: 5.5,
      baseIndex: -1,
      slot,
      active: true,
    };
    const prev = bySlot.get(slot);
    if (prev) Object.assign(prev, pose);
    else {
      live.push(pose);
      bySlot.set(slot, pose);
    }
    refreshDrawCount();
    selectedSlot = slot;
    writeSlot(pose);
    markMatrices();
    showHighlightOnly(pose);
    return slot;
  }

  function deleteSelected(): boolean {
    const b = getSelected();
    if (!b) return false;
    b.active = false;
    hideProxy();
    ensureChimneySlot(b.slot, false);
    ensureCanopySlot(b.slot, false);
    selectedSlot = -1;
    hideSlot(b.slot);
    markMatrices();
    return true;
  }

  for (let i = 0; i < capacity; i++) hideSlot(i);
  for (let i = 0; i < chimneyCap; i++) chimneys.setMatrixAt(i, zero);
  setFromEdits(initialEdits);

  for (const mesh of [walls, plinths, roofs, ridges, eavesL, eavesR, chimneys, canopySlabs, posts]) {
    mesh.frustumCulled = false;
    scene.add(mesh);
  }
  scene.add(proxy);
  scene.add(highlight);

  return {
    capacity,
    baseCount,
    instanceBufferBytes,
    get live() {
      return live;
    },
    get selectedSlot() {
      return selectedSlot;
    },
    setFromEdits,
    toEdits,
    selectSlot,
    clearSelection,
    pickAt,
    moveSelected,
    commitSelected,
    rotateSelected,
    resizeSelected,
    setSelectedSize,
    addAt,
    deleteSelected,
    syncSlot,
    syncAll,
    flushUploads: markMatricesNow,
    getSelected,
    dispose() {
      if (markTimer) window.clearTimeout(markTimer);
      scene.remove(highlight, proxy, walls, plinths, roofs, ridges, eavesL, eavesR, chimneys, canopySlabs, posts);
      for (const g of [wallGeo, plinthGeo, roofGeo, fasciaGeo, chimneyGeo, postGeo, highlightGeo]) g.dispose();
      highlightEdge.geometry.dispose();
      (highlightEdge.material as THREE.Material).dispose();
      for (const m of [wallMat, plinthMat, roofMat, fasciaMat, chimneyMat, canopySlabMat, postMat]) m.dispose();
      for (const mesh of [
        proxyWall,
        proxyPlinth,
        proxyRoof,
        proxyRidge,
        proxyEaveL,
        proxyEaveR,
        proxyChimney,
        proxyCanopySlab,
        ...proxyPosts,
      ]) {
        (mesh.material as THREE.Material).dispose();
      }
      wallTex.dispose();
      roofTex.dispose();
      plinthTex.dispose();
      (highlight.material as THREE.Material).dispose();
    },
  };
}

export type { BuildingFootprint };
