import { useEffect, useRef, useState } from "react";
import {
  createTouch,
  type DevBuildingSnapshot,
  type DevLayer,
  type DevTool,
  type DevTreeKind,
  type DevTreeSnapshot,
  type FlyoverApi,
  type HudSnapshot,
} from "@/game/types";

const INITIAL: HudSnapshot = {
  alt: 0,
  agl: 0,
  speed: 0,
  cruise: 42,
  zoom: 1,
  heading: 90,
  headingText: "E",
  waypoint: "Idyllwild Garage",
  tod: "midday",
  todLabel: "Midday",
  muted: false,
  boosting: false,
  engaged: false,
  topView: false,
};

const DIRS: [string, number][] = [
  ["N", 0],
  ["NE", 45],
  ["E", 90],
  ["SE", 135],
  ["S", 180],
  ["SW", 225],
  ["W", 270],
  ["NW", 315],
];

export function FlyoverApp() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const apiRef = useRef<FlyoverApi | null>(null);
  const touch = useRef(createTouch()).current;
  const knob = useRef<HTMLElement>(null);
  const stickId = useRef<number | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL);
  const [engaged, setEngaged] = useState(false);
  const [locked, setLocked] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  const [places, setPlaces] = useState<{ id: string; name: string; saved?: boolean }[]>([]);
  const [placesOpen, setPlacesOpen] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [placeName, setPlaceName] = useState("");
  const [devMode, setDevMode] = useState(false);
  const [devLayer, setDevLayer] = useState<DevLayer>("buildings");
  const [devTool, setDevTool] = useState<DevTool>("select");
  const [treeKind, setTreeKind] = useState<DevTreeKind>("pine");
  const [selected, setSelected] = useState<DevBuildingSnapshot>(null);
  const [selectedTree, setSelectedTree] = useState<DevTreeSnapshot>(null);
  const [exportText, setExportText] = useState<string | null>(null);
  const [devNote, setDevNote] = useState<string | null>(null);
  const [devPanelCollapsed, setDevPanelCollapsed] = useState(false);

  function refreshDevSelection() {
    const api = apiRef.current;
    if (!api) return;
    setSelected(api.getSelectedBuilding());
    setSelectedTree(api.getSelectedTree());
    setDevTool(api.getDevTool());
    setDevLayer(api.getDevLayer());
    setTreeKind(api.getDevTreeKind());
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let dead = false;
    let api: FlyoverApi | null = null;
    void import("@/game/flyover").then(async ({ createFlyover }) => {
      if (dead || !canvasRef.current) return;
      const created = await createFlyover(canvasRef.current, touch, {
        onHud: (h) => {
          if (!dead) setHud(h);
        },
        onEngage: () => {
          if (!dead) setEngaged(true);
        },
        onFail: (m) => {
          if (!dead) setFail(m);
        },
        onPlaces: (list) => {
          if (!dead) setPlaces(list);
        },
        onDevChange: (on) => {
          if (dead) return;
          setDevMode(on);
          if (!on) {
            setSelected(null);
            setSelectedTree(null);
            setExportText(null);
            setDevNote(null);
            setDevPanelCollapsed(false);
          }
        },
        onDevSelection: () => {
          if (!dead) refreshDevSelection();
        },
      });
      if (dead) {
        created.dispose();
        return;
      }
      api = created;
      apiRef.current = created;
    });
    return () => {
      dead = true;
      api?.dispose();
      apiRef.current = null;
    };
  }, [touch]);

  useEffect(() => {
    const sync = () => setLocked(document.pointerLockElement === canvasRef.current);
    document.addEventListener("pointerlockchange", sync);
    return () => document.removeEventListener("pointerlockchange", sync);
  }, []);

  // Keep --app-h in sync with the visual viewport so Safari toolbar show/hide
  // and keyboard focus never shift fixed HUD / touch controls.
  useEffect(() => {
    const root = document.documentElement;
    const pin = () => {
      const h = window.visualViewport?.height ?? window.innerHeight;
      root.style.setProperty("--app-h", `${Math.round(h)}px`);
      if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    };
    pin();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", pin);
    vv?.addEventListener("scroll", pin);
    window.addEventListener("resize", pin);
    window.addEventListener("orientationchange", pin);
    return () => {
      vv?.removeEventListener("resize", pin);
      vv?.removeEventListener("scroll", pin);
      window.removeEventListener("resize", pin);
      window.removeEventListener("orientationchange", pin);
    };
  }, []);

  function resetPageScroll() {
    window.scrollTo(0, 0);
  }

  function stop() {
    apiRef.current?.halt();
    placeKnob(0, 0);
    touch.up = 0;
    touch.boost = false;
  }

  function look() {
    const canvas = canvasRef.current;
    apiRef.current?.engage();
    if (!canvas || apiRef.current?.isDevMode()) return;
    const lock = canvas.requestPointerLock();
    void lock?.catch(() => {});
  }

  function placeKnob(dx: number, dy: number) {
    touch.ax = dx;
    touch.ay = -dy;
    if (knob.current) knob.current.style.transform = `translate(${dx * 34}px, ${dy * 34}px)`;
  }

  function stickMove(e: React.PointerEvent<HTMLDivElement>) {
    if (stickId.current !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    let dx = (e.clientX - (rect.left + rect.width / 2)) / (rect.width * 0.36);
    let dy = (e.clientY - (rect.top + rect.height / 2)) / (rect.height * 0.36);
    const len = Math.hypot(dx, dy);
    if (len > 1) {
      dx /= len;
      dy /= len;
    }
    if (len < 0.28) {
      placeKnob(0, 0);
      return;
    }
    placeKnob(dx, dy);
  }

  function stickRelease(e: React.PointerEvent<HTMLDivElement>) {
    if (stickId.current !== e.pointerId) return;
    stickId.current = null;
    if (Math.hypot(touch.ax, touch.ay) < 0.28) placeKnob(0, 0);
  }

  async function onSendToApp() {
    const api = apiRef.current;
    if (!api) return;
    const text = api.exportBuildingEdits();
    const filename = api.getSendEditsFilename();
    const note = (msg: string) => {
      setDevNote(msg);
      window.setTimeout(() => setDevNote(null), 1800);
    };
    const markSent = () => {
      api.markEditsSent();
    };

    try {
      const file = new File([text], filename, { type: "application/json" });
      const nav = navigator as Navigator & {
        canShare?: (data: ShareData) => boolean;
      };
      if (typeof nav.share === "function" && typeof nav.canShare === "function") {
        const withFiles = { files: [file], title: "Idyllwild edits" } as ShareData;
        if (nav.canShare(withFiles)) {
          await nav.share(withFiles);
          setExportText(null);
          markSent();
          note("Ready to send");
          return;
        }
      }
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "Idyllwild edits", text });
        setExportText(null);
        markSent();
        note("Ready to send");
        return;
      }
    } catch (err) {
      // AbortError = user dismissed the sheet; don't fall through to clipboard.
      if (err && typeof err === "object" && "name" in err && (err as { name: string }).name === "AbortError") {
        return;
      }
    }

    try {
      await navigator.clipboard.writeText(text);
      setExportText(null);
      markSent();
      note("Copied");
    } catch {
      setExportText(text);
      note("Copy failed — select text below");
    }
  }

  const hdg = Math.round(hud.heading).toString().padStart(3, "0");
  const rootClass = [
    "fly-root",
    engaged ? "is-on" : "",
    showInfo ? "show-info" : "",
    devMode ? "is-dev" : "",
    devMode && devPanelCollapsed ? "is-dev-collapsed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const hasSelection = devLayer === "buildings" ? Boolean(selected) : Boolean(selectedTree);

  return (
    <div className={rootClass}>
      <canvas ref={canvasRef} className="fly-canvas" />
      <div className="vignette" />
      <div className="crosshair" />
      <header className="hud-top">
        <div className="wordmark">
          <strong>Idyllwild Flyover</strong>
          <button type="button" className="place-name" onClick={() => setShowInfo((v) => !v)}>
            {hud.waypoint}
          </button>
        </div>
        <div className="compass" aria-hidden="true">
          <div className="compass-caret" />
          {DIRS.map(([label, deg]) => {
            let delta = deg - hud.heading;
            delta = ((delta + 540) % 360) - 180;
            if (Math.abs(delta) > 72) return null;
            return (
              <span key={label} className="compass-mark" style={{ transform: `translateX(${delta * 2.15}px)` }}>
                {label}
              </span>
            );
          })}
        </div>
        <div className="hud-right">
          <div className="hud-right-top">
            <div className="alt-readout" aria-live="polite">
              <span>Altitude</span>
              <strong>{hud.alt.toLocaleString()} m</strong>
              <em>{hud.agl} m above ground</em>
            </div>
            <button type="button" className="stop" onClick={stop}>
              Stop
            </button>
          </div>
        </div>
      </header>
      <div className="hud-actions">
        <button type="button" onClick={() => setPlacesOpen((v) => !v)} data-on={placesOpen ? "true" : "false"}>
          Places
        </button>
        <button type="button" onClick={() => apiRef.current?.cycleLight()} data-on="true">
          {hud.todLabel}
        </button>
        <button type="button" onClick={() => apiRef.current?.toggleMute()} data-on={hud.muted ? "true" : "false"}>
          {hud.muted ? "Sound off" : "Sound"}
        </button>
        <button
          type="button"
          onClick={() => apiRef.current?.toggleTopView()}
          data-on={hud.topView ? "true" : "false"}
        >
          Top
        </button>
        <button
          type="button"
          className="dev-chip"
          data-on={devMode ? "true" : "false"}
          onClick={() => {
            const api = apiRef.current;
            if (!api) return;
            if (api.isDevMode()) api.exitDevMode();
            else {
              setPlacesOpen(false);
              setDevPanelCollapsed(false);
              api.enterDevMode();
            }
          }}
        >
          Dev
        </button>
      </div>
      {placesOpen ? (
        <div className="places">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const name = placeName.trim();
              if (!name) return;
              apiRef.current?.savePlace(name);
              setPlaceName("");
            }}
          >
            <input
              value={placeName}
              placeholder="Name this view"
              maxLength={40}
              aria-label="Place name"
              onChange={(e) => setPlaceName(e.target.value)}
              onFocus={resetPageScroll}
              onBlur={resetPageScroll}
            />
            <button type="submit">Save</button>
          </form>
          <div className="places-list">
            {places.map((p) => (
              <div className="place-row" key={p.id}>
                <button
                  type="button"
                  data-on={p.name === hud.waypoint ? "true" : "false"}
                  onClick={() => {
                    apiRef.current?.goTo(p.id);
                    setPlacesOpen(false);
                  }}
                >
                  {p.name}
                </button>
                {p.saved ? (
                  <button
                    type="button"
                    className="drop"
                    aria-label={`Remove ${p.name}`}
                    onClick={() => apiRef.current?.removePlace(p.id)}
                  >
                    ×
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {showInfo ? (
        <dl className="telem">
          <dt>ALT</dt>
          <dd>{hud.alt} m</dd>
          <dt>AGL</dt>
          <dd>{hud.agl} m</dd>
          <dt>SPD</dt>
          <dd>
            {hud.speed.toFixed(1)}
            {hud.boosting ? <em> boost</em> : null}
          </dd>
          <dt>HDG</dt>
          <dd>
            {hud.headingText} {hdg}°
          </dd>
          <dt>CRZ</dt>
          <dd>{Math.round(hud.cruise)} m/s</dd>
          <dt>ZOOM</dt>
          <dd>{hud.zoom.toFixed(1)}×</dd>
        </dl>
      ) : null}
      {!engaged ? (
        <section className="gate">
          <h1>Idyllwild Flyover</h1>
          <p>Arcade drone — personal prototype</p>
          <p className="published">{__APP_PUBLISHED_AT__}</p>
          <button type="button" onClick={look}>
            Click to fly
          </button>
          <dl className="keys">
            <dt>Mouse</dt>
            <dd>look</dd>
            <dt>W A S D</dt>
            <dd>fly and strafe</dd>
            <dt>Space Q / C E</dt>
            <dd>up / down</dd>
            <dt>Shift · scroll</dt>
            <dd>boost · speed</dd>
            <dt>Pinch</dt>
            <dd>zoom the camera</dd>
            <dt>N · L · M</dt>
            <dd>places key · light · mute</dd>
          </dl>
        </section>
      ) : null}
      {engaged && !locked && !fail && !devMode ? (
        <button type="button" className="resume" onClick={look}>
          Click to look
        </button>
      ) : null}
      {fail ? <p className="fail">{fail}</p> : null}
      <p className="legend">Esc releases the mouse · stay above the granite</p>
      {devMode ? (
        <div
          className={`dev-panel${devPanelCollapsed ? " is-collapsed" : ""}`}
          role="region"
          aria-label="Scene editor"
        >
          <button
            type="button"
            className="dev-collapse"
            aria-expanded={!devPanelCollapsed}
            aria-controls="dev-panel-body"
            onClick={() => setDevPanelCollapsed((v) => !v)}
          >
            <span className="dev-collapse-handle" aria-hidden="true" />
            <span className="dev-collapse-label">{devPanelCollapsed ? "Dev tools" : "Hide tools"}</span>
          </button>
          <div id="dev-panel-body" className="dev-panel-body" hidden={devPanelCollapsed}>
            <div className="dev-row">
              <button
                type="button"
                data-on={devLayer === "buildings" ? "true" : "false"}
                onClick={() => {
                  apiRef.current?.setDevLayer("buildings");
                  setDevLayer("buildings");
                }}
              >
                Bldgs
              </button>
              <button
                type="button"
                data-on={devLayer === "trees" ? "true" : "false"}
                onClick={() => {
                  apiRef.current?.setDevLayer("trees");
                  setDevLayer("trees");
                }}
              >
                Trees
              </button>
              <button
                type="button"
                data-on={devTool === "select" ? "true" : "false"}
                onClick={() => {
                  apiRef.current?.setDevTool("select");
                  setDevTool("select");
                }}
              >
                Select
              </button>
              <button
                type="button"
                data-on={devTool === "add" ? "true" : "false"}
                onClick={() => {
                  apiRef.current?.setDevTool("add");
                  setDevTool("add");
                }}
              >
                Add
              </button>
            </div>
            {devLayer === "trees" ? (
              <div className="dev-row dev-row-6">
                <button
                  type="button"
                  data-on={treeKind === "pine" ? "true" : "false"}
                  onClick={() => {
                    apiRef.current?.setDevTreeKind("pine");
                    setTreeKind("pine");
                  }}
                >
                  Pine
                </button>
                <button
                  type="button"
                  data-on={treeKind === "sequoia" ? "true" : "false"}
                  onClick={() => {
                    apiRef.current?.setDevTreeKind("sequoia");
                    setTreeKind("sequoia");
                  }}
                >
                  Sequoia
                </button>
                <button type="button" onClick={() => apiRef.current?.undoDevEdit()}>
                  Undo
                </button>
                <button type="button" className="dev-send" onClick={() => void onSendToApp()}>
                  Send to app
                </button>
                <button type="button" disabled={!hasSelection} onClick={() => apiRef.current?.deleteSelected()}>
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => {
                    apiRef.current?.resetBuildingEdits();
                    setDevNote("Edits reset");
                    window.setTimeout(() => setDevNote(null), 1600);
                  }}
                >
                  Reset
                </button>
              </div>
            ) : (
              <div className="dev-row dev-row-6">
                <button type="button" onClick={() => apiRef.current?.undoDevEdit()}>
                  Undo
                </button>
                <button type="button" className="dev-send" onClick={() => void onSendToApp()}>
                  Send to app
                </button>
                <button
                  type="button"
                  disabled={!hasSelection}
                  onClick={() => apiRef.current?.rotateSelected(-Math.PI / 12)}
                >
                  Rot −
                </button>
                <button
                  type="button"
                  disabled={!hasSelection}
                  onClick={() => apiRef.current?.rotateSelected(Math.PI / 12)}
                >
                  Rot +
                </button>
                <button type="button" disabled={!hasSelection} onClick={() => apiRef.current?.deleteSelected()}>
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => {
                    apiRef.current?.resetBuildingEdits();
                    setDevNote("Edits reset");
                    window.setTimeout(() => setDevNote(null), 1600);
                  }}
                >
                  Reset
                </button>
              </div>
            )}
            {devLayer === "trees" ? (
              <div className="dev-row dev-row-edit">
                <button
                  type="button"
                  disabled={!hasSelection}
                  onClick={() => apiRef.current?.rotateSelected(-Math.PI / 12)}
                >
                  Rot −
                </button>
                <button
                  type="button"
                  disabled={!hasSelection}
                  onClick={() => apiRef.current?.rotateSelected(Math.PI / 12)}
                >
                  Rot +
                </button>
                <span>Ht</span>
                <button
                  type="button"
                  disabled={!hasSelection}
                  onClick={() =>
                    apiRef.current?.resizeSelected(
                      0,
                      0,
                      (selectedTree?.kind ?? treeKind) === "pine" ? -1 : -0.1,
                    )
                  }
                >
                  −
                </button>
                <button
                  type="button"
                  disabled={!hasSelection}
                  onClick={() =>
                    apiRef.current?.resizeSelected(
                      0,
                      0,
                      (selectedTree?.kind ?? treeKind) === "pine" ? 1 : 0.1,
                    )
                  }
                >
                  +
                </button>
              </div>
            ) : (
              <div className="dev-row dev-size">
                <span>W</span>
                <button type="button" disabled={!hasSelection} onClick={() => apiRef.current?.resizeSelected(-1, 0, 0)}>
                  −
                </button>
                <button type="button" disabled={!hasSelection} onClick={() => apiRef.current?.resizeSelected(1, 0, 0)}>
                  +
                </button>
                <span>D</span>
                <button type="button" disabled={!hasSelection} onClick={() => apiRef.current?.resizeSelected(0, -1, 0)}>
                  −
                </button>
                <button type="button" disabled={!hasSelection} onClick={() => apiRef.current?.resizeSelected(0, 1, 0)}>
                  +
                </button>
                <span>H</span>
                <button type="button" disabled={!hasSelection} onClick={() => apiRef.current?.resizeSelected(0, 0, -0.5)}>
                  −
                </button>
                <button type="button" disabled={!hasSelection} onClick={() => apiRef.current?.resizeSelected(0, 0, 0.5)}>
                  +
                </button>
              </div>
            )}
            <div className="dev-footer">
              <p className="dev-status">
                {devNote
                  ? devNote
                  : selected && devLayer === "buildings"
                    ? `${selected.kind === "canopy" ? "Canopy" : "Bldg"} ${selected.slot} · ${selected.w.toFixed(1)}×${selected.d.toFixed(1)}×${selected.h.toFixed(1)} m`
                    : selectedTree && devLayer === "trees"
                      ? `${selectedTree.kind} ${selectedTree.id} · h ${selectedTree.s.toFixed(1)}`
                      : devTool === "add"
                        ? devLayer === "trees"
                          ? `Tap to place a ${treeKind}`
                          : "Tap ground to place a building"
                        : devLayer === "trees"
                          ? "Tap a tree to select · drag to move"
                          : "Tap a building to select · drag to move"}
              </p>
              <button type="button" className="dev-exit" onClick={() => apiRef.current?.exitDevMode()}>
                Exit
              </button>
            </div>
            {exportText ? (
              <textarea
                className="dev-export"
                readOnly
                value={exportText}
                aria-label="Exported scene edits"
                onFocus={resetPageScroll}
                onBlur={resetPageScroll}
              />
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="touch-controls">
        <div
          className="stick"
          onPointerDown={(e) => {
            e.stopPropagation();
            e.currentTarget.setPointerCapture(e.pointerId);
            stickId.current = e.pointerId;
            apiRef.current?.engage();
            stickMove(e);
          }}
          onPointerMove={stickMove}
          onPointerUp={stickRelease}
          onPointerCancel={stickRelease}
        >
          <i ref={knob} />
        </div>
        <div className="pad">
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              touch.up = 1;
            }}
            onPointerUp={() => {
              touch.up = 0;
            }}
            onPointerCancel={() => {
              touch.up = 0;
            }}
          >
            ↑ Up
          </button>
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              touch.up = -1;
            }}
            onPointerUp={() => {
              touch.up = 0;
            }}
            onPointerCancel={() => {
              touch.up = 0;
            }}
          >
            ↓ Down
          </button>
          {!devMode ? (
            <>
              <button
                type="button"
                className="boost"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  touch.boost = true;
                }}
                onPointerUp={() => {
                  touch.boost = false;
                }}
                onPointerCancel={() => {
                  touch.boost = false;
                }}
              >
                Boost
              </button>
              <button type="button" onClick={() => apiRef.current?.nudgeCruise(-1)}>
                {"<"} Slower
              </button>
              <button type="button" onClick={() => apiRef.current?.nudgeCruise(1)}>
                Faster {">"}
              </button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
