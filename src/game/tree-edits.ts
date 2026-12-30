export const MAX_ADDED_TREES = 32;

export type TreeKind = "pine" | "sequoia";

export type TreePose = {
  x: number;
  z: number;
  /** Visual height scale. */
  s: number;
  rot: number;
  kind: TreeKind;
  hue: number;
};

export type TreeEdits = {
  /** Overrides keyed by base id (`p:<i>` forest, `s:<i>` park sequoia). */
  overrides: Record<string, TreePose>;
  deleted: string[];
  added: TreePose[];
};

export type LiveTree = TreePose & {
  id: string;
  /** Index into the pine or sequoia instance buffer. */
  slot: number;
  active: boolean;
};

export function emptyTreeEdits(): TreeEdits {
  return { overrides: {}, deleted: [], added: [] };
}

export function treeKey(kind: "pine" | "sequoia", index: number): string {
  return `${kind === "pine" ? "p" : "s"}:${index}`;
}

function isTreePose(v: unknown): v is TreePose {
  if (!v || typeof v !== "object") return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.x === "number" &&
    Number.isFinite(p.x) &&
    typeof p.z === "number" &&
    Number.isFinite(p.z) &&
    typeof p.s === "number" &&
    Number.isFinite(p.s) &&
    typeof p.rot === "number" &&
    Number.isFinite(p.rot) &&
    (p.kind === "pine" || p.kind === "sequoia") &&
    typeof p.hue === "number" &&
    Number.isFinite(p.hue)
  );
}

export function normalizeTreeEdits(raw: unknown): TreeEdits {
  const out = emptyTreeEdits();
  if (!raw || typeof raw !== "object") return out;
  const doc = raw as Record<string, unknown>;
  if (doc.overrides && typeof doc.overrides === "object") {
    for (const [key, value] of Object.entries(doc.overrides as Record<string, unknown>)) {
      if (!/^[ps]:\d+$/.test(key)) continue;
      if (!isTreePose(value)) continue;
      out.overrides[key] = { ...value };
    }
  }
  if (Array.isArray(doc.deleted)) {
    const seen = new Set<string>();
    for (const id of doc.deleted) {
      if (typeof id !== "string" || !/^[ps]:\d+$/.test(id)) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      out.deleted.push(id);
    }
  }
  if (Array.isArray(doc.added)) {
    for (const row of doc.added) {
      if (!isTreePose(row)) continue;
      out.added.push({ ...row });
    }
  }
  return out;
}

export function mergeTreeEdits(base: TreeEdits, over: TreeEdits): TreeEdits {
  const deleted = new Set(base.deleted);
  for (const id of over.deleted) deleted.add(id);
  const overrides = { ...base.overrides };
  for (const [key, pose] of Object.entries(over.overrides)) {
    overrides[key] = { ...pose };
    deleted.delete(key);
  }
  return {
    overrides,
    deleted: [...deleted].sort(),
    added: [...base.added.map((p) => ({ ...p })), ...over.added.map((p) => ({ ...p }))],
  };
}

export function cloneTreeEdits(doc: TreeEdits): TreeEdits {
  return {
    overrides: Object.fromEntries(Object.entries(doc.overrides).map(([k, v]) => [k, { ...v }])),
    deleted: [...doc.deleted],
    added: doc.added.map((p) => ({ ...p })),
  };
}

export function treeEditsAreEmpty(doc: TreeEdits): boolean {
  return doc.deleted.length === 0 && doc.added.length === 0 && Object.keys(doc.overrides).length === 0;
}
