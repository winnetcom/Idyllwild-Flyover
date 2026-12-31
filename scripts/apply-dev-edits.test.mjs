import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { normalizeDevEdits, summarizeDevEdits } from "./apply-dev-edits.mjs";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts/apply-dev-edits.mjs");

test("normalizeDevEdits accepts old Export JSON without places/rev", () => {
  const doc = normalizeDevEdits({
    version: 1,
    overrides: { "10": { x: 1, z: 2, w: 3, d: 4, angle: 0.5, h: 6 } },
    deleted: [1, 1, 2],
    added: [{ x: 0, z: 0, w: 5, d: 5, angle: 0, h: 4, kind: "canopy" }],
    trees: {
      overrides: {},
      deleted: ["p:3"],
      added: [{ x: 1, z: 2, s: 8, rot: 0.1, kind: "pine", hue: 0.2 }],
    },
  });
  assert.equal(doc.version, 1);
  assert.equal(doc.deleted.length, 2);
  assert.equal(doc.added[0].kind, "canopy");
  assert.equal(doc.trees.added.length, 1);
  assert.deepEqual(doc.places, []);
  assert.equal(doc.rev, undefined);
});

test("normalizeDevEdits keeps places + rev", () => {
  const doc = normalizeDevEdits({
    version: 1,
    rev: "abc-123",
    exportedAt: "2026-12-31T00:00:00.000Z",
    overrides: {},
    deleted: [],
    added: [],
    trees: { overrides: {}, deleted: [], added: [] },
    places: [
      {
        id: "saved-1",
        name: "Lookout",
        x: 1,
        y: 2,
        z: 3,
        lookX: 4,
        lookY: 5,
        lookZ: 6,
        hover: 12,
        zoom: 1.5,
      },
    ],
  });
  assert.equal(doc.rev, "abc-123");
  assert.equal(doc.places.length, 1);
  assert.equal(doc.places[0].name, "Lookout");
  assert.equal(doc.places[0].zoom, 1.5);
  const s = summarizeDevEdits(doc);
  assert.equal(s.places, 1);
  assert.equal(s.rev, "abc-123");
});

test("apply-dev-edits round-trip writes identical normalized JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "apply-dev-edits-"));
  const sample = join(dir, "sample.json");
  const payload = {
    version: 1,
    rev: "round-trip-rev",
    exportedAt: "2026-12-31T12:00:00.000Z",
    overrides: {},
    deleted: [236],
    added: [{ x: 72.45, z: 456.44, w: 14.59, d: 12.7, angle: 2.022, h: 5.5 }],
    trees: {
      overrides: {},
      deleted: [],
      added: [{ x: 10, z: 20, s: 9, rot: 0.2, kind: "pine", hue: 0.1 }],
    },
    places: [
      {
        id: "saved-test",
        name: "Test Place",
        x: 100,
        y: 200,
        z: 300,
        lookX: 101,
        lookY: 201,
        lookZ: 301,
        hover: 40,
      },
    ],
  };
  writeFileSync(sample, `${JSON.stringify(payload)}\n`);

  // Run against a copy of the script's normalize via a dry parse, then invoke
  // the CLI writing into temp mirrors of the two targets by monkeypatching —
  // instead, call normalize and compare to what the CLI would write.
  const normalized = normalizeDevEdits(payload);
  const expected = `${JSON.stringify(normalized, null, 2)}\n`;

  const pub = join(ROOT, "public/terrain/building-edits.json");
  const ios = join(ROOT, "ios/YosemiteFlyover/WebBundle/terrain/building-edits.json");
  const beforePub = readFileSync(pub, "utf8");
  const beforeIos = readFileSync(ios, "utf8");
  try {
    const run = spawnSync(process.execPath, [SCRIPT, sample], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    assert.match(run.stdout, /places=1/);
    assert.match(run.stdout, /added=1/);
    assert.equal(readFileSync(pub, "utf8"), expected);
    assert.equal(readFileSync(ios, "utf8"), expected);
    // Second apply of the written file is a no-op identity.
    const run2 = spawnSync(process.execPath, [SCRIPT, pub], { encoding: "utf8" });
    assert.equal(run2.status, 0, run2.stderr || run2.stdout);
    assert.equal(readFileSync(pub, "utf8"), expected);
  } finally {
    writeFileSync(pub, beforePub);
    writeFileSync(ios, beforeIos);
    rmSync(dir, { recursive: true, force: true });
  }
});
