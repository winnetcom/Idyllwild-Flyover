export type TimeOfDay = "golden" | "midday" | "dusk";

export type TouchState = {
  /** Strafe. -1 left, +1 right. */
  ax: number;
  /** Forward. -1 back, +1 forward. */
  ay: number;
  /** Climb. -1 down, +1 up. */
  up: number;
  boost: boolean;
  /** Look deltas in pixels, consumed by the sim each frame. */
  lookX: number;
  lookY: number;
};

export type HudSnapshot = {
  alt: number;
  agl: number;
  speed: number;
  cruise: number;
  /** 1 is the normal lens. Higher is zoomed in. */
  zoom: number;
  heading: number;
  headingText: string;
  waypoint: string;
  tod: TimeOfDay;
  todLabel: string;
  muted: boolean;
  boosting: boolean;
  engaged: boolean;
  /** Straight-down camera (Top button). */
  topView: boolean;
};

export type DevLayer = "buildings" | "trees";
export type DevTool = "select" | "add";
export type DevTreeKind = "pine" | "sequoia";

export type DevBuildingSnapshot = {
  slot: number;
  x: number;
  z: number;
  w: number;
  d: number;
  angle: number;
  h: number;
  kind?: "building" | "canopy";
} | null;

export type DevTreeSnapshot = {
  id: string;
  x: number;
  z: number;
  s: number;
  kind: DevTreeKind;
} | null;

export type FlyoverApi = {
  dispose: () => void;
  engage: () => void;
  next: () => void;
  cycleLight: () => void;
  toggleMute: () => void;
  /** Toggle straight-down camera; tap again to restore prior pitch. */
  toggleTopView: () => void;
  isTopView: () => boolean;
  nudgeCruise: (dir: number) => void;
  halt: () => void;
  goTo: (id: string) => void;
  savePlace: (name: string) => void;
  removePlace: (id: string) => void;
  /** Enter Dev mode at the current camera view. */
  enterDevMode: () => void;
  exitDevMode: () => void;
  isDevMode: () => boolean;
  setDevLayer: (layer: DevLayer) => void;
  getDevLayer: () => DevLayer;
  setDevTool: (tool: DevTool) => void;
  getDevTool: () => DevTool;
  setDevTreeKind: (kind: DevTreeKind) => void;
  getDevTreeKind: () => DevTreeKind;
  rotateSelected: (deltaRad: number) => void;
  /** Buildings: dw/dd/dh. Trees: only dh is used as height-scale delta. */
  resizeSelected: (dw: number, dd: number, dh: number) => void;
  deleteSelected: () => void;
  undoDevEdit: () => void;
  resetBuildingEdits: () => void;
  /** Pack buildings + trees + saved places for Send to app / clipboard. */
  exportBuildingEdits: () => string;
  /** Filename for the Send to app share file (idyllwild-edits-…). */
  getSendEditsFilename: () => string;
  /** Mark local edits dirty=false with the sent rev so later edits stay until republish. */
  markEditsSent: () => void;
  getSelectedBuilding: () => DevBuildingSnapshot;
  getSelectedTree: () => DevTreeSnapshot;
};

export function createTouch(): TouchState {
  return { ax: 0, ay: 0, up: 0, boost: false, lookX: 0, lookY: 0 };
}
