import * as THREE from "three";
import { terrainHeight } from "@/game/terrain";

/**
 * San Jacinto Peak summit marker.
 *
 * World position is the highest DEM cell within ~60 m of 33.8144 N, -116.6794 W
 * from the extended terrain bake (see public/terrain/meta.json "summit").
 */
export const SUMMIT = { x: -7654.5, z: -2819.3, elevFt: 10834 };

function makeSignTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;

  g.fillStyle = "#8b6238";
  g.fillRect(0, 0, w, h);
  g.fillStyle = "#a87848";
  g.fillRect(6, 6, w - 12, h - 12);
  g.strokeStyle = "#3d2a18";
  g.lineWidth = 4;
  g.strokeRect(4, 4, w - 8, h - 8);
  g.strokeStyle = "#f0d9a8";
  g.lineWidth = 2;
  g.strokeRect(10, 10, w - 20, h - 20);

  g.fillStyle = "#fffdf6";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = "bold 32px Georgia, 'Times New Roman', serif";
  g.fillText("San Jacinto Peak", w / 2, h * 0.38);
  g.font = "bold 26px Georgia, 'Times New Roman', serif";
  g.fillText(`Elev. ${SUMMIT.elevFt.toLocaleString("en-US")} ft`, w / 2, h * 0.68);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

/**
 * Small wooden trail sign on two posts at the true DEM summit.
 * One shared canvas texture on both faces — cheap on memory.
 */
export function addSummitSign(scene: THREE.Scene): THREE.Group {
  const root = new THREE.Group();
  root.name = "san-jacinto-summit-sign";

  const cx = SUMMIT.x;
  const cz = SUMMIT.z;
  const ground = terrainHeight(cx, cz);

  // Flyover-scale trail sign — readable near the Places hover (~40 m).
  const wood = new THREE.MeshLambertMaterial({ color: 0x6b4a2e });
  const postH = 3.4;
  const postGeo = new THREE.BoxGeometry(0.22, postH, 0.22);
  const postGap = 2.15;
  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(postGeo, wood);
    post.position.set(cx, ground + postH * 0.5, cz + side * postGap * 0.5);
    root.add(post);
  }

  const boardW = 3.6;
  const boardH = 1.8;
  const boardY = ground + 2.55;
  const signTex = makeSignTexture();
  // Unlit so lettering stays readable at altitude regardless of sun angle.
  const boardMat = new THREE.MeshBasicMaterial({ map: signTex });
  const boardGeo = new THREE.PlaneGeometry(boardW, boardH);
  // Two single-sided boards so both faces read correctly (no mirrored backface).
  for (const yaw of [Math.PI / 2, -Math.PI / 2]) {
    const board = new THREE.Mesh(boardGeo, boardMat);
    board.position.set(cx, boardY, cz);
    board.rotation.y = yaw;
    root.add(board);
  }

  const cap = new THREE.Mesh(
    new THREE.BoxGeometry(boardW + 0.16, 0.12, 0.2),
    new THREE.MeshLambertMaterial({ color: 0x5a3d26 }),
  );
  cap.position.set(cx, boardY + boardH * 0.5 + 0.08, cz);
  cap.rotation.y = Math.PI / 2;
  root.add(cap);

  scene.add(root);
  return root;
}
