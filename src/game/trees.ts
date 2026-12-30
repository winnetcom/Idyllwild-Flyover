import * as THREE from "three";
import { IDYPARK } from "@/game/idypark";
import { terrainHeight, type Scatter } from "@/game/terrain";
import {
  MAX_ADDED_TREES,
  emptyTreeEdits,
  treeKey,
  type LiveTree,
  type TreeEdits,
  type TreeKind,
  type TreePose,
} from "@/game/tree-edits";

function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}

/** Fixed Idypark young sequoias (editable via Dev mode). */
export function idyparkSequoias(): { x: number; z: number; s: number; rot: number }[] {
  const cx = IDYPARK.x;
  const cz = IDYPARK.z;
  const spots: [number, number, number][] = [
    [cx - 9.5, cz - 7.5, 1.15],
    [cx + 9.2, cz - 6.8, 1.0],
    [cx - 8.8, cz + 7.2, 1.25],
    [cx + 8.5, cz + 6.5, 0.95],
    [cx - 2.5, cz - 8.5, 0.85],
  ];
  return spots.map(([x, z, s]) => ({
    x,
    z,
    s,
    rot: (x * 0.7 + z) % (Math.PI * 2),
  }));
}

export type TreeSystem = {
  selectedId: string;
  instanceBufferBytes: number;
  setFromEdits: (edits: TreeEdits) => void;
  toEdits: () => TreeEdits;
  selectId: (id: string) => void;
  clearSelection: () => void;
  pickAt: (worldX: number, worldZ: number) => string;
  moveSelected: (x: number, z: number) => void;
  commitSelected: () => void;
  rotateSelected: (deltaRad: number) => void;
  resizeSelected: (ds: number) => void;
  setSelectedKind: (kind: TreeKind) => void;
  addAt: (x: number, z: number, kind: TreeKind) => string;
  deleteSelected: () => boolean;
  getSelected: () => LiveTree | null;
  dispose: () => void;
};

function applyEdits(
  forest: Scatter[],
  park: { x: number; z: number; s: number; rot: number }[],
  edits: TreeEdits,
): LiveTree[] {
  const deleted = new Set(edits.deleted);
  const live: LiveTree[] = [];

  for (let i = 0; i < forest.length; i++) {
    const id = treeKey("pine", i);
    const src = forest[i]!;
    if (deleted.has(id)) {
      live.push({
        id,
        slot: -1,
        active: false,
        x: src.x,
        z: src.z,
        s: src.s,
        rot: src.rot,
        kind: "pine",
        hue: src.hue,
      });
      continue;
    }
    const over = edits.overrides[id];
    if (over) {
      live.push({ ...over, id, slot: -1, active: true });
    } else {
      live.push({
        id,
        slot: -1,
        active: true,
        x: src.x,
        z: src.z,
        s: src.s,
        rot: src.rot,
        kind: "pine",
        hue: src.hue,
      });
    }
  }

  for (let i = 0; i < park.length; i++) {
    const id = treeKey("sequoia", i);
    const src = park[i]!;
    if (deleted.has(id)) {
      live.push({
        id,
        slot: -1,
        active: false,
        x: src.x,
        z: src.z,
        s: src.s,
        rot: src.rot,
        kind: "sequoia",
        hue: 0.35,
      });
      continue;
    }
    const over = edits.overrides[id];
    if (over) {
      live.push({ ...over, id, slot: -1, active: true });
    } else {
      live.push({
        id,
        slot: -1,
        active: true,
        x: src.x,
        z: src.z,
        s: src.s,
        rot: src.rot,
        kind: "sequoia",
        hue: 0.35,
      });
    }
  }

  const addN = Math.min(edits.added.length, MAX_ADDED_TREES);
  for (let i = 0; i < addN; i++) {
    live.push({ ...edits.added[i]!, id: `a:${i}`, slot: -1, active: true });
  }
  return live;
}

function liveToTreeEdits(
  forest: Scatter[],
  park: { x: number; z: number; s: number; rot: number }[],
  live: LiveTree[],
): TreeEdits {
  const doc = emptyTreeEdits();
  const byId = new Map(live.map((t) => [t.id, t]));

  for (let i = 0; i < forest.length; i++) {
    const id = treeKey("pine", i);
    const cur = byId.get(id);
    const orig = forest[i]!;
    if (!cur || !cur.active) {
      doc.deleted.push(id);
      continue;
    }
    if (
      cur.kind !== "pine" ||
      cur.x !== orig.x ||
      cur.z !== orig.z ||
      cur.s !== orig.s ||
      cur.rot !== orig.rot ||
      cur.hue !== orig.hue
    ) {
      doc.overrides[id] = {
        x: cur.x,
        z: cur.z,
        s: cur.s,
        rot: cur.rot,
        kind: cur.kind,
        hue: cur.hue,
      };
    }
  }

  for (let i = 0; i < park.length; i++) {
    const id = treeKey("sequoia", i);
    const cur = byId.get(id);
    const orig = park[i]!;
    if (!cur || !cur.active) {
      doc.deleted.push(id);
      continue;
    }
    if (
      cur.kind !== "sequoia" ||
      cur.x !== orig.x ||
      cur.z !== orig.z ||
      cur.s !== orig.s ||
      cur.rot !== orig.rot
    ) {
      doc.overrides[id] = {
        x: cur.x,
        z: cur.z,
        s: cur.s,
        rot: cur.rot,
        kind: cur.kind,
        hue: cur.hue,
      };
    }
  }

  for (const t of live) {
    if (!t.id.startsWith("a:") || !t.active) continue;
    doc.added.push({ x: t.x, z: t.z, s: t.s, rot: t.rot, kind: t.kind, hue: t.hue });
  }
  return doc;
}

/**
 * Forest pines (instanced billboards) + Idypark/extra sequoias (instanced meshes).
 * Selected tree uses a proxy so drags do not re-upload the full pine buffer.
 */
export function createTreeSystem(
  scene: THREE.Scene,
  forest: Scatter[],
  pineGeo: THREE.BufferGeometry,
  pineMat: THREE.MeshLambertMaterial,
  initialEdits: TreeEdits,
): TreeSystem {
  const park = idyparkSequoias();
  const pineCap = forest.length + MAX_ADDED_TREES;
  const seqCap = park.length + MAX_ADDED_TREES;

  const pines = new THREE.InstancedMesh(pineGeo, pineMat, Math.max(1, pineCap));
  pines.count = forest.length;
  pines.frustumCulled = false;

  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.32, 4.2, 6);
  const folGeos = [
    new THREE.ConeGeometry(1.1, 2.4, 7),
    new THREE.ConeGeometry(0.85, 2.0, 7),
    new THREE.ConeGeometry(0.55, 1.5, 7),
  ];
  const trunkMat = new THREE.MeshLambertMaterial({ color: 0x6a3a28 });
  const folMat = new THREE.MeshLambertMaterial({ color: 0x2f5a38 });
  const seqTrunk = new THREE.InstancedMesh(trunkGeo, trunkMat, Math.max(1, seqCap));
  const seqFol = folGeos.map((g) => new THREE.InstancedMesh(g, folMat, Math.max(1, seqCap)));
  for (const m of [seqTrunk, ...seqFol]) {
    m.count = park.length;
    m.frustumCulled = false;
  }

  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);

  const highlightGeo = new THREE.BoxGeometry(1, 1, 1);
  const highlight = new THREE.Mesh(
    highlightGeo,
    new THREE.MeshBasicMaterial({
      color: 0x7dffb0,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    }),
  );
  highlight.visible = false;
  highlight.frustumCulled = false;
  highlight.renderOrder = 3;
  const highlightEdge = new THREE.LineSegments(
    new THREE.EdgesGeometry(highlightGeo),
    new THREE.LineBasicMaterial({ color: 0xd8ffe8 }),
  );
  highlight.add(highlightEdge);

  // Proxies — one pine billboard + one sequoia stack; only the active kind is shown.
  const proxyPine = new THREE.Mesh(pineGeo, pineMat.clone());
  proxyPine.visible = false;
  const proxySeq = new THREE.Group();
  proxySeq.visible = false;
  const proxyTrunk = new THREE.Mesh(trunkGeo, trunkMat);
  const proxyFols = folGeos.map((g) => new THREE.Mesh(g, folMat));
  proxySeq.add(proxyTrunk, ...proxyFols);

  let live: LiveTree[] = [];
  let selectedId = "";
  let proxyActive = false;
  const byId = new Map<string, LiveTree>();

  // Slot pools: base forest/park occupy 0..n-1; added use free slots from n..
  let pineDraw = forest.length;
  let seqDraw = park.length;

  const instanceBufferBytes =
    Math.max(1, pineCap) * 64 +
    Math.max(1, pineCap) * 12 +
    Math.max(1, seqCap) * 64 * 4;

  function hidePineSlot(slot: number): void {
    pines.setMatrixAt(slot, zero);
  }

  function hideSeqSlot(slot: number): void {
    seqTrunk.setMatrixAt(slot, zero);
    for (const m of seqFol) m.setMatrixAt(slot, zero);
  }

  function writePine(slot: number, t: TreePose): void {
    const y = terrainHeight(t.x, t.z);
    dummy.position.set(t.x, y, t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.set(t.s * 0.92, t.s, t.s * 0.92);
    dummy.updateMatrix();
    pines.setMatrixAt(slot, dummy.matrix);
    tint.setRGB(0.72 + t.hue * 0.2, 0.82 + t.hue * 0.1, 0.62);
    pines.setColorAt(slot, tint);
  }

  function writeSeq(slot: number, t: TreePose): void {
    const y = terrainHeight(t.x, t.z);
    const sc = t.s;
    dummy.position.set(t.x, y + 2.1 * sc, t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    seqTrunk.setMatrixAt(slot, dummy.matrix);
    const ys = [4.2 * 0.42, 4.2 * 0.72, 4.2 * 0.98];
    for (let i = 0; i < seqFol.length; i++) {
      dummy.position.set(t.x, y + ys[i]! * sc, t.z);
      dummy.rotation.set(0, t.rot, 0);
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      seqFol[i]!.setMatrixAt(slot, dummy.matrix);
    }
  }

  function markPine(): void {
    pines.instanceMatrix.needsUpdate = true;
    if (pines.instanceColor) pines.instanceColor.needsUpdate = true;
  }

  function markSeq(): void {
    seqTrunk.instanceMatrix.needsUpdate = true;
    for (const m of seqFol) m.instanceMatrix.needsUpdate = true;
  }

  function layoutProxy(t: LiveTree): void {
    const y = terrainHeight(t.x, t.z);
    if (t.kind === "pine") {
      proxyPine.visible = true;
      proxySeq.visible = false;
      proxyPine.position.set(t.x, y, t.z);
      proxyPine.rotation.set(0, t.rot, 0);
      proxyPine.scale.set(t.s * 0.92, t.s, t.s * 0.92);
      (proxyPine.material as THREE.MeshLambertMaterial).color.setRGB(
        0.72 + t.hue * 0.2,
        0.82 + t.hue * 0.1,
        0.62,
      );
      highlight.position.set(t.x, y + t.s * 0.55, t.z);
      highlight.scale.set(t.s * 0.7, t.s * 1.15, t.s * 0.7);
    } else {
      proxyPine.visible = false;
      proxySeq.visible = true;
      const sc = t.s;
      proxyTrunk.position.set(t.x, y + 2.1 * sc, t.z);
      proxyTrunk.rotation.set(0, t.rot, 0);
      proxyTrunk.scale.set(sc, sc, sc);
      const ys = [4.2 * 0.42, 4.2 * 0.72, 4.2 * 0.98];
      for (let i = 0; i < proxyFols.length; i++) {
        proxyFols[i]!.position.set(t.x, y + ys[i]! * sc, t.z);
        proxyFols[i]!.rotation.set(0, t.rot, 0);
        proxyFols[i]!.scale.setScalar(sc);
      }
      highlight.position.set(t.x, y + 3.2 * sc, t.z);
      highlight.scale.set(2.4 * sc, 5.5 * sc, 2.4 * sc);
    }
    highlight.rotation.set(0, t.rot, 0);
    highlight.visible = true;
  }

  function hideProxy(): void {
    proxyActive = false;
    proxyPine.visible = false;
    proxySeq.visible = false;
    highlight.visible = false;
  }

  function assignSlots(): void {
    // Clear buffers
    for (let i = 0; i < pineCap; i++) hidePineSlot(i);
    for (let i = 0; i < seqCap; i++) hideSeqSlot(i);

    let pineNext = forest.length;
    let seqNext = park.length;
    // Reserve base slots for matching ids when kind matches origin.
    for (const t of live) {
      t.slot = -1;
      if (!t.active) continue;
      if (proxyActive && t.id === selectedId) continue;

      if (t.kind === "pine") {
        let slot = -1;
        if (t.id.startsWith("p:")) {
          const idx = Number(t.id.slice(2));
          if (Number.isInteger(idx) && idx >= 0 && idx < forest.length) slot = idx;
        }
        if (slot < 0) {
          if (pineNext >= pineCap) continue;
          slot = pineNext++;
        }
        t.slot = slot;
        writePine(slot, t);
      } else {
        let slot = -1;
        if (t.id.startsWith("s:")) {
          const idx = Number(t.id.slice(2));
          if (Number.isInteger(idx) && idx >= 0 && idx < park.length) slot = idx;
        }
        if (slot < 0) {
          if (seqNext >= seqCap) continue;
          slot = seqNext++;
        }
        t.slot = slot;
        writeSeq(slot, t);
      }
    }
    pineDraw = Math.max(forest.length, pineNext);
    seqDraw = Math.max(park.length, seqNext);
    pines.count = Math.max(1, pineDraw);
    seqTrunk.count = Math.max(1, seqDraw);
    for (const m of seqFol) m.count = Math.max(1, seqDraw);
    markPine();
    markSeq();
  }

  function hideSelectedInstance(t: LiveTree): void {
    if (t.slot < 0) return;
    if (t.kind === "pine") {
      hidePineSlot(t.slot);
      markPine();
    } else {
      hideSeqSlot(t.slot);
      markSeq();
    }
  }

  function writeSelectedInstance(t: LiveTree): void {
    if (t.slot < 0) return;
    if (t.kind === "pine") {
      writePine(t.slot, t);
      markPine();
    } else {
      writeSeq(t.slot, t);
      markSeq();
    }
  }

  /** Highlight only — keep the instance drawn until a drag starts (avoids full-buffer uploads on tap). */
  function showHighlight(t: LiveTree): void {
    proxyActive = false;
    proxyPine.visible = false;
    proxySeq.visible = false;
    layoutProxy(t);
    // layoutProxy enables the wrong proxy mesh; hide proxies, keep highlight.
    proxyPine.visible = false;
    proxySeq.visible = false;
    highlight.visible = true;
  }

  function beginProxyDrag(t: LiveTree): void {
    if (proxyActive) {
      layoutProxy(t);
      return;
    }
    hideSelectedInstance(t);
    proxyActive = true;
    layoutProxy(t);
  }

  function setFromEdits(edits: TreeEdits): void {
    live = applyEdits(forest, park, edits);
    byId.clear();
    for (const t of live) byId.set(t.id, t);
    if (selectedId && !byId.get(selectedId)?.active) {
      selectedId = "";
      hideProxy();
    }
    assignSlots();
    if (selectedId) {
      const t = byId.get(selectedId);
      if (t?.active) showHighlight(t);
    }
  }

  function toEdits(): TreeEdits {
    return liveToTreeEdits(forest, park, live);
  }

  function getSelected(): LiveTree | null {
    const t = byId.get(selectedId);
    return t?.active ? t : null;
  }

  function selectId(id: string): void {
    if (selectedId && selectedId !== id) {
      const prev = byId.get(selectedId);
      if (prev?.active && proxyActive) writeSelectedInstance(prev);
      hideProxy();
    }
    const t = byId.get(id);
    selectedId = t?.active ? id : "";
    if (selectedId) showHighlight(t!);
    else hideProxy();
  }

  function clearSelection(): void {
    if (!selectedId) return;
    const prev = byId.get(selectedId);
    if (prev?.active && proxyActive) writeSelectedInstance(prev);
    hideProxy();
    selectedId = "";
  }

  function pickAt(worldX: number, worldZ: number): string {
    let best = "";
    let bestDist = Infinity;
    for (const t of live) {
      if (!t.active) continue;
      const rad = t.kind === "pine" ? t.s * 0.45 : t.s * 1.4;
      const d = Math.hypot(worldX - t.x, worldZ - t.z);
      if (d > rad + 1.5) continue;
      if (d < bestDist) {
        bestDist = d;
        best = t.id;
      }
    }
    return best;
  }

  function moveSelected(x: number, z: number): void {
    const t = getSelected();
    if (!t) return;
    t.x = x;
    t.z = z;
    beginProxyDrag(t);
  }

  function commitSelected(): void {
    const t = getSelected();
    if (!t) return;
    if (proxyActive) {
      writeSelectedInstance(t);
      // Stay selected with highlight only.
      showHighlight(t);
    } else {
      writeSelectedInstance(t);
      showHighlight(t);
    }
  }

  function rotateSelected(deltaRad: number): void {
    const t = getSelected();
    if (!t) return;
    t.rot += deltaRad;
    if (proxyActive) hideProxy();
    writeSelectedInstance(t);
    showHighlight(t);
  }

  function resizeSelected(ds: number): void {
    const t = getSelected();
    if (!t) return;
    t.s = clamp(t.s + ds, t.kind === "pine" ? 6 : 0.55, t.kind === "pine" ? 36 : 2.4);
    if (proxyActive) hideProxy();
    writeSelectedInstance(t);
    showHighlight(t);
  }

  function setSelectedKind(kind: TreeKind): void {
    const t = getSelected();
    if (!t || t.kind === kind) return;
    // Hide old-kind slot, then full reslot once for the kind switch.
    if (t.slot >= 0) hideSelectedInstance(t);
    t.kind = kind;
    t.slot = -1;
    if (kind === "pine" && t.s < 6) t.s = 14;
    if (kind === "sequoia" && t.s > 2.4) t.s = 1.1;
    hideProxy();
    assignSlots();
    showHighlight(t);
  }

  function addAt(x: number, z: number, kind: TreeKind): string {
    let added = 0;
    for (const t of live) if (t.id.startsWith("a:") && t.active) added += 1;
    if (added >= MAX_ADDED_TREES) return "";
    if (selectedId) clearSelection();
    const id = `a:${Date.now().toString(36)}`;
    const pose: LiveTree = {
      id,
      slot: -1,
      active: true,
      x,
      z,
      s: kind === "pine" ? 14 : 1.1,
      rot: Math.random() * Math.PI * 2,
      kind,
      hue: Math.random(),
    };
    live.push(pose);
    byId.set(id, pose);
    selectedId = id;
    assignSlots();
    showHighlight(pose);
    return id;
  }

  function deleteSelected(): boolean {
    const t = getSelected();
    if (!t) return false;
    t.active = false;
    if (t.slot >= 0) hideSelectedInstance(t);
    hideProxy();
    selectedId = "";
    return true;
  }

  setFromEdits(initialEdits);

  scene.add(pines, seqTrunk, ...seqFol, proxyPine, proxySeq, highlight);

  return {
    get selectedId() {
      return selectedId;
    },
    instanceBufferBytes,
    setFromEdits,
    toEdits,
    selectId,
    clearSelection,
    pickAt,
    moveSelected,
    commitSelected,
    rotateSelected,
    resizeSelected,
    setSelectedKind,
    addAt,
    deleteSelected,
    getSelected,
    dispose() {
      scene.remove(pines, seqTrunk, ...seqFol, proxyPine, proxySeq, highlight);
      trunkGeo.dispose();
      for (const g of folGeos) g.dispose();
      trunkMat.dispose();
      folMat.dispose();
      (proxyPine.material as THREE.Material).dispose();
      highlightGeo.dispose();
      highlightEdge.geometry.dispose();
      (highlightEdge.material as THREE.Material).dispose();
      (highlight.material as THREE.Material).dispose();
      pines.dispose();
      seqTrunk.dispose();
      for (const m of seqFol) m.dispose();
    },
  };
}
