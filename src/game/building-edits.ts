import type { BuildingFootprint, Waypoint } from "@/game/terrain";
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

/** Saved camera place (same shape as flyover Spot without the runtime `saved` flag). */
export type SavedPlace = Waypoint & {
  zoom?: number;
};

export type BuildingEditsDoc = {
  version: typeof BUILDING_EDITS_VERSION;
  /** Published / export revision id. Absent in older localStorage / Export JSON. */
  rev?: string;
  /** ISO timestamp set by Send to app. */
  exportedAt?: string;
  /**
   * Local-only: true after an edit (or after send until content matches the
   * published bundle). Never written into the repo bundle.
   */
  dirty?: boolean;
  /** Overrides keyed by base building index. */
  overrides: Record<string, BuildingPose>;
  /** Base indices removed from the scene. */
  deleted: number[];
  /** Buildings appended after the base set. */
  added: BuildingPose[];
  /** Forest + Idypark tree edits (optional in older files). */
  trees: TreeEdits;
  /** Published saved places (optional in older files). */
  places: SavedPlace[];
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
  return {
    version: BUILDING_EDITS_VERSION,
    overrides: {},
    deleted: [],
    added: [],
    trees: emptyTreeEdits(),
    places: [],
  };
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

function isSavedPlace(v: unknown): v is SavedPlace {
  if (!v || typeof v !== "object") return false;
  const p = v as Record<string, unknown>;
  if (typeof p.id !== "string" || !p.id) return false;
  if (typeof p.name !== "string" || !p.name) return false;
  for (const key of ["x", "y", "z", "lookX", "lookY", "lookZ", "hover"] as const) {
    if (typeof p[key] !== "number" || !Number.isFinite(p[key])) return false;
  }
  if (p.zoom !== undefined && (typeof p.zoom !== "number" || !Number.isFinite(p.zoom) || p.zoom <= 0)) {
    return false;
  }
  return true;
}

export function normalizeSavedPlace(raw: unknown): SavedPlace | null {
  if (!isSavedPlace(raw)) return null;
  const out: SavedPlace = {
    id: raw.id,
    name: raw.name.slice(0, 40),
    x: raw.x,
    y: raw.y,
    z: raw.z,
    lookX: raw.lookX,
    lookY: raw.lookY,
    lookZ: raw.lookZ,
    hover: raw.hover,
  };
  if (typeof raw.zoom === "number" && Number.isFinite(raw.zoom) && raw.zoom > 0) {
    out.zoom = raw.zoom;
  }
  return out;
}

export function normalizePlaces(raw: unknown): SavedPlace[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedPlace[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    const place = normalizeSavedPlace(row);
    if (!place) continue;
    if (seen.has(place.id)) continue;
    seen.add(place.id);
    out.push(place);
  }
  return out;
}

export function cloneSavedPlace(p: SavedPlace): SavedPlace {
  const out: SavedPlace = {
    id: p.id,
    name: p.name,
    x: p.x,
    y: p.y,
    z: p.z,
    lookX: p.lookX,
    lookY: p.lookY,
    lookZ: p.lookZ,
    hover: p.hover,
  };
  if (typeof p.zoom === "number") out.zoom = p.zoom;
  return out;
}

export function normalizeBuildingEdits(raw: unknown): BuildingEditsDoc {
  const out = emptyBuildingEdits();
  if (!raw || typeof raw !== "object") return out;
  const doc = raw as Record<string, unknown>;
  if (typeof doc.rev === "string" && doc.rev.trim()) out.rev = doc.rev.trim();
  if (typeof doc.exportedAt === "string" && doc.exportedAt.trim()) out.exportedAt = doc.exportedAt.trim();
  if (doc.dirty === true) out.dirty = true;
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
  out.places = normalizePlaces(doc.places);
  return out;
}

/** Later docs win on the same base index; added lists concatenate. Places: later ids replace. */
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
  const placeMap = new Map<string, SavedPlace>();
  for (const p of base.places) placeMap.set(p.id, cloneSavedPlace(p));
  for (const p of over.places) placeMap.set(p.id, cloneSavedPlace(p));
  return {
    version: BUILDING_EDITS_VERSION,
    rev: over.rev ?? base.rev,
    exportedAt: over.exportedAt ?? base.exportedAt,
    dirty: over.dirty || base.dirty || undefined,
    overrides,
    deleted: [...deleted].sort((a, b) => a - b),
    added: [...base.added.map((p) => clonePose(p)), ...over.added.map((p) => clonePose(p))],
    trees: mergeTreeEdits(base.trees, over.trees),
    places: [...placeMap.values()],
  };
}

export function cloneBuildingEdits(doc: BuildingEditsDoc): BuildingEditsDoc {
  const out: BuildingEditsDoc = {
    version: BUILDING_EDITS_VERSION,
    overrides: Object.fromEntries(Object.entries(doc.overrides).map(([k, v]) => [k, clonePose(v)])),
    deleted: [...doc.deleted],
    added: doc.added.map((p) => clonePose(p)),
    trees: cloneTreeEdits(doc.trees),
    places: doc.places.map((p) => cloneSavedPlace(p)),
  };
  if (doc.rev) out.rev = doc.rev;
  if (doc.exportedAt) out.exportedAt = doc.exportedAt;
  if (doc.dirty) out.dirty = true;
  return out;
}

export function buildingEditsAreEmpty(doc: BuildingEditsDoc): boolean {
  // Places are stored under yosemite-flyover-places, not this key.
  return (
    doc.deleted.length === 0 &&
    doc.added.length === 0 &&
    Object.keys(doc.overrides).length === 0 &&
    treeEditsAreEmpty(doc.trees) &&
    !doc.rev &&
    !doc.dirty
  );
}

/**
 * Scene content only — ignores rev / timestamp / dirty / places.
 * Places live in yosemite-flyover-places locally and are compared separately.
 */
export function buildingEditsContentEqual(a: BuildingEditsDoc, b: BuildingEditsDoc): boolean {
  const strip = (doc: BuildingEditsDoc) => ({
    version: BUILDING_EDITS_VERSION,
    overrides: doc.overrides,
    deleted: [...doc.deleted].sort((x, y) => x - y),
    added: doc.added,
    trees: {
      overrides: doc.trees.overrides,
      deleted: [...doc.trees.deleted].sort(),
      added: doc.trees.added,
    },
  });
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}

/**
 * Resolve session edits from bundled + local.
 * Local replaces bundled (no stacking). Legacy local without `rev` still merges
 * once so older phone data is not dropped relative to the published bundle.
 */
export function resolveSessionBuildingEdits(
  bundled: BuildingEditsDoc,
  local: BuildingEditsDoc,
): { session: BuildingEditsDoc; clearLocal: boolean } {
  const localEmpty =
    local.deleted.length === 0 &&
    local.added.length === 0 &&
    Object.keys(local.overrides).length === 0 &&
    treeEditsAreEmpty(local.trees) &&
    !local.rev &&
    !local.dirty;

  if (localEmpty) {
    return { session: cloneBuildingEdits(bundled), clearLocal: false };
  }

  // Legacy Export / pre-rev localStorage: keep prior merge behavior so existing
  // phone edits are not silently dropped against a newer published bundle.
  if (!local.rev && local.dirty !== true) {
    const merged = mergeBuildingEdits(bundled, local);
    if (buildingEditsContentEqual(merged, bundled)) {
      return { session: cloneBuildingEdits(bundled), clearLocal: true };
    }
    return { session: merged, clearLocal: false };
  }

  if (
    buildingEditsContentEqual(local, bundled) ||
    (Boolean(local.rev) && local.rev === bundled.rev && !local.dirty)
  ) {
    return { session: cloneBuildingEdits(bundled), clearLocal: true };
  }

  return { session: cloneBuildingEdits(local), clearLocal: false };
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
    // Places live in yosemite-flyover-places; keep the building key lean.
    const { places: _places, exportedAt: _exportedAt, ...rest } = doc;
    const payload: BuildingEditsDoc = { ...rest, places: [] };
    localStorage.setItem(BUILDING_EDITS_KEY, JSON.stringify(payload));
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

export function newEditsRev(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `rev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function formatEditsFilename(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `idyllwild-edits-${stamp}.json`;
}

/** Bundle / share payload (no local-only dirty flag). */
export function toPublishableBuildingEdits(
  doc: BuildingEditsDoc,
  places: SavedPlace[],
  opts?: { rev?: string; exportedAt?: string },
): BuildingEditsDoc {
  const out = cloneBuildingEdits(doc);
  delete out.dirty;
  out.places = places.map((p) => cloneSavedPlace(p));
  out.rev = opts?.rev ?? doc.rev ?? newEditsRev();
  out.exportedAt = opts?.exportedAt ?? new Date().toISOString();
  return out;
}

export function exportBuildingEditsJson(doc: BuildingEditsDoc): string {
  const { dirty: _dirty, ...rest } = doc;
  return `${JSON.stringify(rest, null, 2)}\n`;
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
