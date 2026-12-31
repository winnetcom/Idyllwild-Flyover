#!/usr/bin/env node
/**
 * Bake a Dev "Send to app" JSON (or older Export JSON) into the published
 * building-edits bundle for web + iOS.
 *
 *   node scripts/apply-dev-edits.mjs <file.json>
 *   node scripts/apply-dev-edits.mjs -   # read stdin
 *
 * Plain Node 18+ — no npm install.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TARGETS = [
  join(ROOT, "public/terrain/building-edits.json"),
  join(ROOT, "ios/YosemiteFlyover/WebBundle/terrain/building-edits.json"),
];

const VERSION = 1;

function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function normalizeKind(v) {
  if (v === "canopy") return "canopy";
  if (v === "building") return "building";
  return undefined;
}

function isPose(v) {
  if (!v || typeof v !== "object") return false;
  if (
    !isFiniteNumber(v.x) ||
    !isFiniteNumber(v.z) ||
    !isFiniteNumber(v.w) ||
    !isFiniteNumber(v.d) ||
    !isFiniteNumber(v.angle) ||
    !isFiniteNumber(v.h)
  ) {
    return false;
  }
  if (v.kind !== undefined && v.kind !== "building" && v.kind !== "canopy") return false;
  return true;
}

function clonePose(p) {
  const out = { x: p.x, z: p.z, w: p.w, d: p.d, angle: p.angle, h: p.h };
  const kind = normalizeKind(p.kind);
  if (kind) out.kind = kind;
  return out;
}

function isTreePose(v) {
  if (!v || typeof v !== "object") return false;
  return (
    isFiniteNumber(v.x) &&
    isFiniteNumber(v.z) &&
    isFiniteNumber(v.s) &&
    isFiniteNumber(v.rot) &&
    (v.kind === "pine" || v.kind === "sequoia") &&
    isFiniteNumber(v.hue)
  );
}

function normalizeTrees(raw) {
  const out = { overrides: {}, deleted: [], added: [] };
  if (!raw || typeof raw !== "object") return out;
  if (raw.overrides && typeof raw.overrides === "object") {
    for (const [key, value] of Object.entries(raw.overrides)) {
      if (!/^[ps]:\d+$/.test(key)) continue;
      if (!isTreePose(value)) continue;
      out.overrides[key] = { ...value };
    }
  }
  if (Array.isArray(raw.deleted)) {
    const seen = new Set();
    for (const id of raw.deleted) {
      if (typeof id !== "string" || !/^[ps]:\d+$/.test(id)) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      out.deleted.push(id);
    }
  }
  if (Array.isArray(raw.added)) {
    for (const row of raw.added) {
      if (!isTreePose(row)) continue;
      out.added.push({ ...row });
    }
  }
  return out;
}

function isSavedPlace(v) {
  if (!v || typeof v !== "object") return false;
  if (typeof v.id !== "string" || !v.id) return false;
  if (typeof v.name !== "string" || !v.name) return false;
  for (const key of ["x", "y", "z", "lookX", "lookY", "lookZ", "hover"]) {
    if (!isFiniteNumber(v[key])) return false;
  }
  if (v.zoom !== undefined && (!isFiniteNumber(v.zoom) || v.zoom <= 0)) return false;
  return true;
}

function normalizePlaces(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const row of raw) {
    if (!isSavedPlace(row)) continue;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const place = {
      id: row.id,
      name: String(row.name).slice(0, 40),
      x: row.x,
      y: row.y,
      z: row.z,
      lookX: row.lookX,
      lookY: row.lookY,
      lookZ: row.lookZ,
      hover: row.hover,
    };
    if (isFiniteNumber(row.zoom) && row.zoom > 0) place.zoom = row.zoom;
    out.push(place);
  }
  return out;
}

export function normalizeDevEdits(raw) {
  const out = {
    version: VERSION,
    overrides: {},
    deleted: [],
    added: [],
    trees: { overrides: {}, deleted: [], added: [] },
    places: [],
  };
  if (!raw || typeof raw !== "object") {
    throw new Error("edits JSON must be an object");
  }
  if (raw.version !== undefined && raw.version !== VERSION) {
    throw new Error(`unsupported version: ${raw.version}`);
  }
  if (typeof raw.rev === "string" && raw.rev.trim()) out.rev = raw.rev.trim();
  if (typeof raw.exportedAt === "string" && raw.exportedAt.trim()) {
    out.exportedAt = raw.exportedAt.trim();
  }
  if (raw.overrides && typeof raw.overrides === "object") {
    for (const [key, value] of Object.entries(raw.overrides)) {
      if (!/^\d+$/.test(key)) continue;
      if (!isPose(value)) continue;
      out.overrides[key] = clonePose(value);
    }
  }
  if (Array.isArray(raw.deleted)) {
    const seen = new Set();
    for (const id of raw.deleted) {
      if (typeof id !== "number" || !Number.isInteger(id) || id < 0) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      out.deleted.push(id);
    }
    out.deleted.sort((a, b) => a - b);
  }
  if (Array.isArray(raw.added)) {
    for (const row of raw.added) {
      if (!isPose(row)) continue;
      out.added.push(clonePose(row));
    }
  }
  out.trees = normalizeTrees(raw.trees);
  out.places = normalizePlaces(raw.places);
  return out;
}

export function summarizeDevEdits(doc) {
  return {
    rev: doc.rev ?? "(none)",
    overrides: Object.keys(doc.overrides).length,
    deleted: doc.deleted.length,
    added: doc.added.length,
    treeOverrides: Object.keys(doc.trees.overrides).length,
    treeDeleted: doc.trees.deleted.length,
    treeAdded: doc.trees.added.length,
    places: doc.places.length,
  };
}

function readInput(argv) {
  const path = argv[0];
  if (!path) {
    return { error: "usage: node scripts/apply-dev-edits.mjs <file.json>|-" };
  }
  if (path === "-") {
    const text = readFileSync(0, "utf8");
    return { text, source: "stdin" };
  }
  return { text: readFileSync(path, "utf8"), source: path };
}

function main(argv) {
  const input = readInput(argv);
  if (input.error) {
    console.error(`[apply-dev-edits] ${input.error}`);
    process.exit(1);
  }
  let raw;
  try {
    raw = JSON.parse(input.text);
  } catch (err) {
    console.error(`[apply-dev-edits] invalid JSON from ${input.source}: ${err?.message || err}`);
    process.exit(1);
  }
  let doc;
  try {
    doc = normalizeDevEdits(raw);
  } catch (err) {
    console.error(`[apply-dev-edits] ${err?.message || err}`);
    process.exit(1);
  }
  const body = `${JSON.stringify(doc, null, 2)}\n`;
  for (const target of TARGETS) {
    writeFileSync(target, body, "utf8");
  }
  const s = summarizeDevEdits(doc);
  console.log(`[apply-dev-edits] wrote ${TARGETS.length} files from ${input.source}`);
  console.log(
    `[apply-dev-edits] rev=${s.rev} buildings: overrides=${s.overrides} deleted=${s.deleted} added=${s.added}`,
  );
  console.log(
    `[apply-dev-edits] trees: overrides=${s.treeOverrides} deleted=${s.treeDeleted} added=${s.treeAdded} · places=${s.places}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
