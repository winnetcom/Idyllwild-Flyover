import * as THREE from "three";
import { terrainHeight } from "@/game/terrain";

/**
 * Idypark — village square beside the carved "Harmony" monument.
 *
 * OpenStreetMap has the Harmony monument (node 3740881868) at
 * 33.744798 N, -116.713122 W, but no Idypark / flagpole feature.
 * Place the square immediately south of the monument on Village Center Drive.
 */
export const HARMONY_LAT = 33.744798;
export const HARMONY_LON = -116.713122;
/** World meters: x = (lat0 - lat) * mPerLat, z = (lon0 - lon) * mPerLon */
export const HARMONY = { x: 133.6, z: 289.0 };
/** ~18 m south of Harmony (positive X). */
export const IDYPARK = { x: 151.6, z: 289.0, lat: 33.744636, lon: -116.713122 };
/** 50 ft flagpole. */
export const FLAGPOLE_H = 15.24;

function makeFlagTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 160;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  // 13 stripes.
  const stripeH = h / 13;
  for (let i = 0; i < 13; i++) {
    g.fillStyle = i % 2 === 0 ? "#b22234" : "#ffffff";
    g.fillRect(0, i * stripeH, w, stripeH + 1);
  }
  // Canton.
  const cw = w * 0.4;
  const ch = stripeH * 7;
  g.fillStyle = "#3c3b6e";
  g.fillRect(0, 0, cw, ch);
  // Simple star field (dots, readable from drone altitude).
  g.fillStyle = "#ffffff";
  for (let row = 0; row < 5; row++) {
    const cols = row % 2 === 0 ? 6 : 5;
    for (let col = 0; col < cols; col++) {
      const sx = (cw / (cols + 1)) * (col + 1) + (row % 2 === 0 ? 0 : cw / (cols + 1) / 2) * 0.15;
      const sy = (ch / 6) * (row + 1);
      g.beginPath();
      g.arc(sx, sy, 2.2, 0, Math.PI * 2);
      g.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeStoneTex(): THREE.CanvasTexture {
  const s = 128;
  const c = document.createElement("canvas");
  c.width = s;
  c.height = s;
  const g = c.getContext("2d")!;
  g.fillStyle = "#8a8378";
  g.fillRect(0, 0, s, s);
  for (let y = 0; y < s; y += 18) {
    let x = (y / 18) % 2 === 0 ? 0 : -12;
    while (x < s) {
      const ww = 20 + ((x + y) % 5) * 2;
      const shade = 0.82 + (((x * 5 + y) % 7) * 0.03);
      g.fillStyle = `rgb(${Math.floor(130 * shade)},${Math.floor(124 * shade)},${Math.floor(112 * shade)})`;
      g.fillRect(x + 1, y + 1, ww - 2, 16);
      g.strokeStyle = "rgba(40,36,30,0.45)";
      g.strokeRect(x + 0.5, y + 0.5, ww - 1, 17);
      x += ww;
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** Young sequoia: tapered trunk + layered foliage cones. */
function sequoiaMesh(scale: number): THREE.Group {
  const g = new THREE.Group();
  const trunkH = 4.2 * scale;
  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18 * scale, 0.32 * scale, trunkH, 6),
    new THREE.MeshLambertMaterial({ color: 0x6a3a28 }),
  );
  trunk.position.y = trunkH * 0.5;
  g.add(trunk);
  const foliageMat = new THREE.MeshLambertMaterial({ color: 0x2f5a38 });
  const tiers = [
    [1.1, 2.4, trunkH * 0.42],
    [0.85, 2.0, trunkH * 0.72],
    [0.55, 1.5, trunkH * 0.98],
  ] as const;
  for (const [r, h, y] of tiers) {
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r * scale, h * scale, 7), foliageMat);
    cone.position.y = y;
    g.add(cone);
  }
  return g;
}

/**
 * Flagpole, low stone walls, and a few young sequoias around Idypark.
 * Visible in normal flight and Dev mode.
 */
export function addIdypark(scene: THREE.Scene): THREE.Group {
  const root = new THREE.Group();
  root.name = "idypark";
  const cx = IDYPARK.x;
  const cz = IDYPARK.z;
  const ground = terrainHeight(cx, cz);

  // Open square ~22 × 18 m, long axis along Village Center Drive (world X).
  const halfW = 11;
  const halfD = 9;
  const wallH = 0.55;
  const wallT = 0.45;
  const stoneTex = makeStoneTex();
  const wallMat = new THREE.MeshLambertMaterial({ map: stoneTex, color: 0xc8c0b4 });

  const segments: [number, number, number, number, number][] = [
    // x, z, sx, sz, yaw — low perimeter with walkway gaps on N/S.
    [cx, cz - halfD, halfW * 2 - 2.5, wallT, 0],
    [cx, cz + halfD, halfW * 2 - 2.5, wallT, 0],
    [cx - halfW, cz - 2.2, wallT, halfD * 2 - 5.5, 0],
    [cx + halfW, cz + 1.5, wallT, halfD * 2 - 4.5, 0],
  ];
  for (const [x, z, sx, sz] of segments) {
    const y0 = terrainHeight(x, z);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, wallH, sz), wallMat);
    mesh.position.set(x, y0 + wallH * 0.5, z);
    root.add(mesh);
  }

  // Flagpole at square center.
  const poleGeo = new THREE.CylinderGeometry(0.08, 0.11, FLAGPOLE_H, 8);
  const pole = new THREE.Mesh(poleGeo, new THREE.MeshLambertMaterial({ color: 0xb0b8c0 }));
  pole.position.set(cx, ground + FLAGPOLE_H * 0.5, cz);
  root.add(pole);

  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(0.16, 8, 6),
    new THREE.MeshLambertMaterial({ color: 0xd4af37 }),
  );
  ball.position.set(cx, ground + FLAGPOLE_H + 0.12, cz);
  root.add(ball);

  const flagW = 2.6;
  const flagH = 1.55;
  const flag = new THREE.Mesh(
    new THREE.PlaneGeometry(flagW, flagH, 1, 1),
    new THREE.MeshLambertMaterial({
      map: makeFlagTexture(),
      side: THREE.DoubleSide,
    }),
  );
  // Hang from near the top, flying roughly +Z (west).
  flag.position.set(cx, ground + FLAGPOLE_H - flagH * 0.55 - 0.35, cz + flagW * 0.5 + 0.12);
  flag.rotation.y = Math.PI / 2;
  root.add(flag);

  // Small concrete pad under the pole.
  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(1.1, 1.2, 0.18, 10),
    new THREE.MeshLambertMaterial({ color: 0x9a9590 }),
  );
  pad.position.set(cx, ground + 0.08, cz);
  root.add(pad);

  // Young sequoias around the square (not inventing other park props).
  const treeSpots: [number, number, number][] = [
    [cx - 9.5, cz - 7.5, 1.15],
    [cx + 9.2, cz - 6.8, 1.0],
    [cx - 8.8, cz + 7.2, 1.25],
    [cx + 8.5, cz + 6.5, 0.95],
    [cx - 2.5, cz - 8.5, 0.85],
  ];
  for (const [tx, tz, sc] of treeSpots) {
    const tree = sequoiaMesh(sc);
    const gy = terrainHeight(tx, tz);
    tree.position.set(tx, gy, tz);
    tree.rotation.y = (tx * 0.7 + tz) % (Math.PI * 2);
    root.add(tree);
  }

  // Soft path tone inside the square (flat disc, subtle).
  const plaza = new THREE.Mesh(
    new THREE.CircleGeometry(Math.min(halfW, halfD) - 1.2, 20),
    new THREE.MeshLambertMaterial({
      color: 0xb0a898,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    }),
  );
  plaza.rotation.x = -Math.PI / 2;
  plaza.position.set(cx, ground + 0.04, cz);
  root.add(plaza);

  scene.add(root);
  return root;
}

/** Overhead Dev-mode camera target for editing near Idypark. */
export function idyparkDevView(): {
  x: number;
  y: number;
  z: number;
  lookX: number;
  lookY: number;
  lookZ: number;
  hover: number;
} {
  const ground = terrainHeight(IDYPARK.x, IDYPARK.z);
  const hover = 88;
  // Slight offset so lookYawPitch stays within the flight pitch clamp (~80°).
  return {
    x: IDYPARK.x + 12,
    y: ground + hover,
    z: IDYPARK.z + 4,
    lookX: IDYPARK.x,
    lookY: ground + 1,
    lookZ: IDYPARK.z,
    hover,
  };
}
