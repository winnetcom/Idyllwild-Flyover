import * as THREE from "three";
import { terrainHeight, WORLD } from "@/game/terrain";

/**
 * Palm Springs Aerial Tramway Upper Terminal / Mountain Station.
 *
 * Position from OSM node 254991961 (33.8133853, -116.638437). Building size
 * from OSM way 46910671 footprint. Elevation / sign text come from the DEM
 * bake (`meta.json` → `tramMountainStation`).
 */
export const TRAM_STATION = {
  x: -7488.7,
  z: -6624.1,
  /** Filled from meta after load when available; DEM default until then. */
  elevFt: 8522,
  elevM: 2597.6,
};

/** Apply DEM-backed elevation from meta.json after terrain load. */
export function setTramStationElev(elevM: number, elevFt: number): void {
  TRAM_STATION.elevM = elevM;
  TRAM_STATION.elevFt = elevFt;
}

function makeSignTexture(elevFt: number): THREE.CanvasTexture {
  const w = 384;
  const h = 168;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;

  g.fillStyle = "#6e4e2e";
  g.fillRect(0, 0, w, h);
  g.fillStyle = "#8a6440";
  g.fillRect(6, 6, w - 12, h - 12);
  g.strokeStyle = "#2f2114";
  g.lineWidth = 4;
  g.strokeRect(4, 4, w - 8, h - 8);
  g.strokeStyle = "#f0d9a8";
  g.lineWidth = 2;
  g.strokeRect(10, 10, w - 20, h - 20);

  g.fillStyle = "#fffdf6";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = "bold 22px Georgia, 'Times New Roman', serif";
  g.fillText("Palm Springs Aerial Tramway", w / 2, h * 0.28);
  g.font = "bold 26px Georgia, 'Times New Roman', serif";
  g.fillText("Mountain Station", w / 2, h * 0.52);
  g.font = "bold 22px Georgia, 'Times New Roman', serif";
  g.fillText(`${elevFt.toLocaleString("en-US")} ft`, w / 2, h * 0.76);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

/**
 * Low-poly Mountain Station + small trail sign + cable toward the valley edge.
 */
export function addMountainStation(scene: THREE.Scene): THREE.Group {
  const root = new THREE.Group();
  root.name = "tram-mountain-station";

  const cx = TRAM_STATION.x;
  const cz = TRAM_STATION.z;
  const ground = terrainHeight(cx, cz);

  // OSM footprint ~81 × 66 m — keep a compact but readable massing for flyover.
  // Unlit-ish bright walls so the station reads at altitude in midday haze.
  const wall = new THREE.MeshBasicMaterial({ color: 0xd8d2c6 });
  const roofMat = new THREE.MeshBasicMaterial({ color: 0x4a5560 });
  const dark = new THREE.MeshBasicMaterial({ color: 0x2c333c });
  const glass = new THREE.MeshBasicMaterial({
    color: 0x8fd0ee,
    transparent: true,
    opacity: 0.62,
  });

  const main = new THREE.Mesh(new THREE.BoxGeometry(42, 9.5, 28), wall);
  main.position.set(cx, ground + 4.75, cz);
  root.add(main);

  const wing = new THREE.Mesh(new THREE.BoxGeometry(18, 6.5, 22), wall);
  wing.position.set(cx + 22, ground + 3.25, cz - 4);
  root.add(wing);

  const roof = new THREE.Mesh(new THREE.BoxGeometry(46, 1.2, 32), roofMat);
  roof.position.set(cx, ground + 10.1, cz);
  root.add(roof);

  const tower = new THREE.Mesh(new THREE.BoxGeometry(6, 16, 6), dark);
  tower.position.set(cx - 14, ground + 8, cz + 8);
  root.add(tower);

  // Viewing deck glazing facing the desert / valley (northeast).
  const window = new THREE.Mesh(new THREE.BoxGeometry(20, 4.5, 0.4), glass);
  window.position.set(cx, ground + 5.5, cz - 14.2);
  root.add(window);

  // Trail sign near the building, readable from the Places hover.
  const wood = new THREE.MeshLambertMaterial({ color: 0x6b4a2e });
  const postH = 3.2;
  const postGeo = new THREE.BoxGeometry(0.2, postH, 0.2);
  const signX = cx + 8;
  const signZ = cz + 22;
  const signGround = terrainHeight(signX, signZ);
  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(postGeo, wood);
    post.position.set(signX + side * 1.35, signGround + postH * 0.5, signZ);
    root.add(post);
  }
  const boardW = 4.4;
  const boardH = 1.9;
  const boardY = signGround + 2.45;
  const signTex = makeSignTexture(TRAM_STATION.elevFt);
  const boardMat = new THREE.MeshBasicMaterial({ map: signTex });
  const boardGeo = new THREE.PlaneGeometry(boardW, boardH);
  for (const yaw of [0, Math.PI]) {
    const board = new THREE.Mesh(boardGeo, boardMat);
    board.position.set(signX, boardY, signZ);
    board.rotation.y = yaw;
    root.add(board);
  }

  // Cable toward Valley Station (OSM 254991960) — stop at the terrain east/north edge.
  // World transform matches the frozen bake: x=(lat0-lat)*mPerLat, z=(lon0-lon)*mPerLon.
  const valleyX = (33.745999999999995 - 33.8368041) * 111132.0;
  const valleyZ = (-116.71000000000001 - -116.6141058) * 92563.09127707206;
  const dirX = valleyX - cx;
  const dirZ = valleyZ - cz;
  const len = Math.hypot(dirX, dirZ) || 1;
  const ux = dirX / len;
  const uz = dirZ / len;

  const cablePts: THREE.Vector3[] = [];
  const startY = ground + 14;
  const maxSpan = 5000;
  for (let i = 0; i <= 28; i++) {
    const t = i / 28;
    const x = cx + ux * t * maxSpan;
    const z = cz + uz * t * maxSpan;
    if (x < WORLD.xMin + 40 || x > WORLD.xMax - 40 || z < WORLD.zMin + 40 || z > WORLD.zMax - 40) {
      break;
    }
    const y = terrainHeight(x, z) + 14 + t * 80;
    const sag = Math.sin(t * Math.PI) * 22;
    cablePts.push(new THREE.Vector3(x, (i === 0 ? startY : y) - sag * 0.2, z));
  }
  if (cablePts.length >= 2) {
    const curve = new THREE.CatmullRomCurve3(cablePts);
    const cableGeo = new THREE.TubeGeometry(curve, 48, 0.45, 5, false);
    const cableMat = new THREE.MeshBasicMaterial({ color: 0x2a2e32 });
    const cable = new THREE.Mesh(cableGeo, cableMat);
    root.add(cable);
  }

  scene.add(root);
  return root;
}
