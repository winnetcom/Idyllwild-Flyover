import type { BuildingFootprint } from "@/game/terrain";
import {
  cloneTreeEdits,
  emptyTreeEdits,
  mergeTreeEdits,
  normalizeTreeEdits,
  treeEditsAreEmpty,
  type TreeEdits,
} from "@/game/tree-edits";

export const BUILDING_EDITS_KEY = "idyllwild-flyover-building-edits";
export const BUILDING_EDITS_VERSION = 1 as const;
/** Extra GPU instance slots for buildings added in Dev mode. */
export const MAX_ADDED_BUILDINGS = 24;

/** Optional render style. Omitted / "building" = normal cabin; "canopy" = raised slab on posts. */
export type BuildingKind = "building" | "canopy";

export type BuildingPose = BuildingFootprint & {
  kind?: BuildingKind;
};

export type BuildingEditsDoc = {
  version: typeof BUILDING_EDITS_VERSION;
  /** Overrides keyed by base building index. */
  overrides: Record<string, BuildingPose>;
  /** Base indices removed from the scene. */
  deleted: number[];
  /** Buildings appended after the base set. */
  added: BuildingPose[];
  /** Forest + Idypark tree edits (optional in older files). */
  trees: TreeEdits;
};

function normalizeKind(v: unknown): BuildingKind | undefined {
  if (v === "canopy") return "canopy";
  if (v === "building") return "building";
  return undefined;
}

function clonePose(p: BuildingPose): BuildingPose {
  const out: BuildingPose = { x: p.x, z: p.z, w: p.w, d: p.d, angle: p.angle, h: p.h };
  if (p.kind === "canopy") out.kind = "canopy";
  else if (p.kind === "building") out.kind = "building";
  return out;
}

export function emptyBuildingEdits(): BuildingEditsDoc {
  return { version: BUILDING_EDITS_VERSION, overrides: {}, deleted: [], added: [], trees: emptyTreeEdits() };
}

function isPose(v: unknown): v is BuildingPose {
  if (!v || typeof v !== "object") return false;
  const p = v as Record<string, unknown>;
  if (
    typeof p.x !== "number" ||
    !Number.isFinite(p.x) ||
    typeof p.z !== "number" ||
    !Number.isFinite(p.z) ||
    typeof p.w !== "number" ||
    !Number.isFinite(p.w) ||
    typeof p.d !== "number" ||
    !Number.isFinite(p.d) ||
    typeof p.angle !== "number" ||
    !Number.isFinite(p.angle) ||
    typeof p.h !== "number" ||
    !Number.isFinite(p.h)
  ) {
    return false;
  }
  if (p.kind !== undefined && p.kind !== "building" && p.kind !== "canopy") return false;
  return true;
}

export function normalizeBuildingEdits(raw: unknown): BuildingEditsDoc {
  const out = emptyBuildingEdits();
  if (!raw || typeof raw !== "object") return out;
  const doc = raw as Record<string, unknown>;
  if (doc.overrides && typeof doc.overrides === "object") {
    for (const [key, value] of Object.entries(doc.overrides as Record<string, unknown>)) {
      if (!/^\d+$/.test(key)) continue;
      if (!isPose(value)) continue;
      const pose = clonePose(value);
      const kind = normalizeKind((value as BuildingPose).kind);
      if (kind) pose.kind = kind;
      else delete pose.kind;
      out.overrides[key] = pose;
    }
  }
  if (Array.isArray(doc.deleted)) {
    const seen = new Set<number>();
    for (const id of doc.deleted) {
      if (typeof id !== "number" || !Number.isInteger(id) || id < 0) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      out.deleted.push(id);
    }
  }
  if (Array.isArray(doc.added)) {
    for (const row of doc.added) {
      if (!isPose(row)) continue;
      const pose = clonePose(row);
      const kind = normalizeKind(row.kind);
      if (kind) pose.kind = kind;
      else delete pose.kind;
      out.added.push(pose);
    }
  }
  out.trees = normalizeTreeEdits(doc.trees);
  return out;
}

/** Later docs win on the same base index; added lists concatenate. */
export function mergeBuildingEdits(base: BuildingEditsDoc, over: BuildingEditsDoc): BuildingEditsDoc {
  const deleted = new Set<number>(base.deleted);
  for (const id of over.deleted) deleted.add(id);
  const overrides = { ...base.overrides };
  for (const [key, pose] of Object.entries(over.overrides)) {
    overrides[key] = clonePose(pose);
    deleted.delete(Number(key));
  }
  // An explicit override implies the building is present again.
  for (const key of Object.keys(over.overrides)) {
    deleted.delete(Number(key));
  }
  return {
    version: BUILDING_EDITS_VERSION,
    overrides,
    deleted: [...deleted].sort((a, b) => a - b),
    added: [...base.added.map((p) => clonePose(p)), ...over.added.map((p) => clonePose(p))],
    trees: mergeTreeEdits(base.trees, over.trees),
  };
}

export function cloneBuildingEdits(doc: BuildingEditsDoc): BuildingEditsDoc {
  return {
    version: BUILDING_EDITS_VERSION,
    overrides: Object.fromEntries(Object.entries(doc.overrides).map(([k, v]) => [k, clonePose(v)])),
    deleted: [...doc.deleted],
    added: doc.added.map((p) => clonePose(p)),
    trees: cloneTreeEdits(doc.trees),
  };
}

export function buildingEditsAreEmpty(doc: BuildingEditsDoc): boolean {
  return (
    doc.deleted.length === 0 &&
    doc.added.length === 0 &&
    Object.keys(doc.overrides).length === 0 &&
    treeEditsAreEmpty(doc.trees)
  );
}

export function loadLocalBuildingEdits(): BuildingEditsDoc {
  try {
    const raw = localStorage.getItem(BUILDING_EDITS_KEY);
    if (!raw) return emptyBuildingEdits();
    return normalizeBuildingEdits(JSON.parse(raw) as unknown);
  } catch {
    return emptyBuildingEdits();
  }
}

export function saveLocalBuildingEdits(doc: BuildingEditsDoc): void {
  try {
    if (buildingEditsAreEmpty(doc)) {
      localStorage.removeItem(BUILDING_EDITS_KEY);
      return;
    }
    localStorage.setItem(BUILDING_EDITS_KEY, JSON.stringify(doc));
  } catch {
    /* ignore quota / private mode */
  }
}

export function clearLocalBuildingEdits(): void {
  try {
    localStorage.removeItem(BUILDING_EDITS_KEY);
  } catch {
    /* ignore */
  }
}

/** Optional bundled file; missing / bad JSON → empty. */
export async function loadBundledBuildingEdits(): Promise<BuildingEditsDoc> {
  try {
    const res = await fetch("/terrain/building-edits.json");
    if (!res.ok) return emptyBuildingEdits();
    return normalizeBuildingEdits(await res.json());
  } catch {
    return emptyBuildingEdits();
  }
}

export function exportBuildingEditsJson(doc: BuildingEditsDoc): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export type LiveBuilding = BuildingPose & {
  /** Index into the base BUILDINGS array, or -1 for an added building. */
  baseIndex: number;
  /** Slot in the InstancedMesh buffers. */
  slot: number;
  active: boolean;
};

export function buildLiveBuildings(
  base: BuildingFootprint[],
  edits: BuildingEditsDoc,
  maxAdded = MAX_ADDED_BUILDINGS,
): LiveBuilding[] {
  const deleted = new Set(edits.deleted);
  const live: LiveBuilding[] = [];
  for (let i = 0; i < base.length; i++) {
    const over = edits.overrides[String(i)];
    const pose = over ? clonePose(over) : { ...base[i]! };
    live.push({
      ...pose,
      baseIndex: i,
      slot: i,
      active: !deleted.has(i),
    });
  }
  const addN = Math.min(edits.added.length, maxAdded);
  for (let i = 0; i < addN; i++) {
    const pose = clonePose(edits.added[i]!);
    live.push({
      ...pose,
      baseIndex: -1,
      slot: base.length + i,
      active: true,
    });
  }
  return live;
}

export function liveToEdits(
  base: BuildingFootprint[],
  live: LiveBuilding[],
  trees: TreeEdits = emptyTreeEdits(),
): BuildingEditsDoc {
  const doc = emptyBuildingEdits();
  doc.trees = cloneTreeEdits(trees);
  const byBase = new Map<number, LiveBuilding>();
  for (const b of live) {
    if (b.baseIndex >= 0) byBase.set(b.baseIndex, b);
  }
  for (let i = 0; i < base.length; i++) {
    const cur = byBase.get(i);
    if (!cur || !cur.active) {
      doc.deleted.push(i);
      continue;
    }
    const orig = base[i]!;
    const kindChanged = cur.kind === "canopy";
    if (
      cur.x !== orig.x ||
      cur.z !== orig.z ||
      cur.w !== orig.w ||
      cur.d !== orig.d ||
      cur.angle !== orig.angle ||
      cur.h !== orig.h ||
      kindChanged
    ) {
      const pose: BuildingPose = {
        x: cur.x,
        z: cur.z,
        w: cur.w,
        d: cur.d,
        angle: cur.angle,
        h: cur.h,
      };
      if (cur.kind === "canopy") pose.kind = "canopy";
      doc.overrides[String(i)] = pose;
    }
  }
  for (const b of live) {
    if (b.baseIndex >= 0) continue;
    if (!b.active) continue;
    const pose: BuildingPose = { x: b.x, z: b.z, w: b.w, d: b.d, angle: b.angle, h: b.h };
    if (b.kind === "canopy") pose.kind = "canopy";
    doc.added.push(pose);
  }
  return doc;
}
