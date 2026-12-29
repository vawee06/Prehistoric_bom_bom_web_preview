import { ui } from "../text/UiText";
import {
  BUILDING_NAMES,
  TILE_BERRY_1,
  TILE_BERRY_2,
  TILE_BERRY_3,
  TILE_BONE,
  TILE_DECO,
  TILE_DIRT,
  TILE_FISH,
  TILE_GRASS,
  TILE_ROCK,
  TILE_SAND,
  TILE_STONE,
  TILE_TREE,
  TILE_WATER,
  cloneCustomMap,
  downloadCustomMap,
  generateCustomMap,
  loadLastCustomMap,
  parseCustomMapJson,
  saveLastCustomMap,
  type CustomMapData,
  type CustomMapTheme,
  type TribeStock,
} from "./CustomMap";

type Category = "terrain" | "resources" | "buildings" | "entities" | "settings";

type Tool =
  | { kind: "tile"; id: string; label: string; tile: number; color: string }
  | { kind: "building"; id: string; label: string; team: 0 | 1; type: number; level: number; color: string }
  | { kind: "removeBuilding"; id: string; label: string; color: string }
  | { kind: "unit"; id: string; label: string; team: 0 | 1; age: number; role: number; color: string }
  | { kind: "animal"; id: string; label: string; animalKind: 0 | 1 | 2; color: string }
  | { kind: "removeEntity"; id: string; label: string; color: string };

const BUILDING_SHORT: Record<number, string> = {
  0: "AR",
  1: "GY",
  2: "HT",
  3: "CH",
  4: "KT",
  5: "RG",
  6: "ST",
  7: "DC",
  8: "SN",
  9: "PA",
  10: "NR",
  11: "TW",
};

const SIZE_PRESETS = [
  { w: 48, h: 48, label: "48×48" },
  { w: 64, h: 64, label: "64×64" },
  { w: 80, h: 64, label: "80×64" },
  { w: 96, h: 64, label: "96×64" },
] as const;

function tileColor(t: number): string {
  if (t === 1) return "#6ea548";
  if (t === 2) return "#659b41";
  if (t >= 0 && t <= 2) return "#74ad4e";
  if (t >= 3 && t <= 5) return "#a9895d";
  if (t >= 9 && t <= 11) return "#d9c282";
  if (t >= 29 && t <= 40) return "#3e84b8";
  if (t >= 41 && t <= 60) return "#7a726a";
  if ((t >= 63 && t <= 75) || (t >= 115 && t <= 127)) return "#9e9ea6";
  if (t === TILE_BERRY_1) return "#6d9d47";
  if (t === TILE_BERRY_2) return "#6d9d47";
  if (t === TILE_BERRY_3) return "#6d9d47";
  if (t === TILE_BONE) return "#7b9b4f";
  if (t === TILE_FISH) return "#3578a8";
  if (t >= 180 && t <= 231) return "#3a6e2d";
  if (t >= 232 && t <= 239) return "#74ad4e";
  return "#74ad4e";
}

function defaultMap(): CustomMapData {
  return (
    loadLastCustomMap() ??
    generateCustomMap({
      name: "My Valley",
      width: 64,
      height: 64,
      theme: "meadow",
      seed: Math.floor(Math.random() * 99999),
      resourceDensity: 2,
      animalCount: 8,
      villagerCount: 10,
      stock: [0, 15, 25, 15, 8],
    })
  );
}

export interface MapEditorCallbacks {
  onPlay(map: CustomMapData): void;
  onClose(): void;
}

export function openMapEditor(host: HTMLElement, callbacks: MapEditorCallbacks): () => void {
  const overlay = document.createElement("div");
  overlay.className = "map-editor";
  host.append(overlay);

  let map: CustomMapData = defaultMap();
  const undoStack: CustomMapData[] = [];
  const redoStack: CustomMapData[] = [];
  let category: Category = "terrain";
  let mode: "paint" | "pan" = "paint";
  let brushSize: 1 | 3 | 5 = 1;
  let toastTimer = 0;

  // Viewport transform (map pixels -> screen pixels).
  let tilePx = 10;
  let camX = 0;
  let camY = 0;

  // Generator form state.
  let genTheme: CustomMapTheme = map.theme;
  let genSizeIdx = SIZE_PRESETS.findIndex(p => p.w === map.width && p.h === map.height);
  if (genSizeIdx < 0) genSizeIdx = 1;
  let genSeed = Math.floor(Math.random() * 99999);
  let genDensity = 2;
  let genAnimals = map.animals.length || 8;
  let genVillagers = Math.max(4, Math.min(18, map.units.filter(u => u.team === 0).length - 1 || 10));

  const t = (key: string, fallback: string) => {
    const val = ui(key);
    return val === key ? fallback : val;
  };

  const toolsByCategory = (): Record<Exclude<Category, "settings">, Tool[]> => ({
    terrain: [
      { kind: "tile", id: "grass", label: t("editor.grass", "Grass"), tile: TILE_GRASS, color: "#74ad4e" },
      { kind: "tile", id: "dirt", label: t("editor.dirt", "Dirt"), tile: TILE_DIRT, color: "#a9895d" },
      { kind: "tile", id: "sand", label: t("editor.sand", "Sand"), tile: TILE_SAND, color: "#d9c282" },
      { kind: "tile", id: "water", label: t("editor.water", "Water"), tile: TILE_WATER, color: "#3e84b8" },
      { kind: "tile", id: "rock", label: t("editor.rock", "Rock"), tile: TILE_ROCK, color: "#7a726a" },
      { kind: "tile", id: "tree", label: t("editor.tree", "Forest"), tile: TILE_TREE, color: "#3a6e2d" },
      { kind: "tile", id: "stone", label: t("editor.stone", "Stone"), tile: TILE_STONE, color: "#9e9ea6" },
    ],
    resources: [
      { kind: "tile", id: "berry1", label: t("editor.berry1", "Berry R"), tile: TILE_BERRY_1, color: "#d64545" },
      { kind: "tile", id: "berry2", label: t("editor.berry2", "Berry O"), tile: TILE_BERRY_2, color: "#e58a2e" },
      { kind: "tile", id: "berry3", label: t("editor.berry3", "Berry P"), tile: TILE_BERRY_3, color: "#8e4ec6" },
      { kind: "tile", id: "bone", label: t("editor.bone", "Bone"), tile: TILE_BONE, color: "#ece6d6" },
      { kind: "tile", id: "fish", label: t("editor.fish", "Fish"), tile: TILE_FISH, color: "#68c7f0" },
      { kind: "tile", id: "deco", label: t("editor.deco", "Decor"), tile: TILE_DECO, color: "#f3e26b" },
    ],
    buildings: [
      { kind: "building", id: "p-camp", label: t("editor.pCamp", "P.Camp"), team: 0, type: 3, level: 1, color: "#3b82f6" },
      { kind: "building", id: "p-store", label: t("editor.pStore", "P.Store"), team: 0, type: 6, level: 1, color: "#2563eb" },
      { kind: "building", id: "p-hut", label: t("editor.pHut", "P.Hut"), team: 0, type: 2, level: 1, color: "#60a5fa" },
      { kind: "building", id: "e-store", label: t("editor.eStore", "E.Store"), team: 1, type: 6, level: 1, color: "#dc2626" },
      { kind: "building", id: "e-hut", label: t("editor.eHut", "E.Hut"), team: 1, type: 2, level: 1, color: "#ef4444" },
      { kind: "building", id: "e-tower", label: t("editor.eTower", "E.Tower"), team: 1, type: 11, level: 2, color: "#991b1b" },
      { kind: "building", id: "e-arm", label: t("editor.eArmoury", "E.Armoury"), team: 1, type: 0, level: 2, color: "#b91c1c" },
      { kind: "building", id: "e-rng", label: t("editor.eRange", "E.Range"), team: 1, type: 5, level: 2, color: "#c2410c" },
      { kind: "building", id: "e-gym", label: t("editor.eGym", "E.Gym"), team: 1, type: 1, level: 2, color: "#be123c" },
      { kind: "removeBuilding", id: "rm-bld", label: t("editor.erase", "Erase"), color: "#64748b" },
    ],
    entities: [
      { kind: "unit", id: "p-chief", label: t("editor.pChief", "P.Chief"), team: 0, age: 35, role: 3, color: "#facc15" },
      { kind: "unit", id: "p-vil", label: t("editor.pVil", "P.Villager"), team: 0, age: 18, role: 2, color: "#38bdf8" },
      { kind: "unit", id: "e-vil", label: t("editor.eVil", "E.Unit"), team: 1, age: 18, role: 2, color: "#f87171" },
      { kind: "animal", id: "deer", label: t("editor.deer", "Deer"), animalKind: 2, color: "#d6a46c" },
      { kind: "animal", id: "boar", label: t("editor.boar", "Boar"), animalKind: 0, color: "#8c5a32" },
      { kind: "animal", id: "predator", label: t("editor.predator", "Beast"), animalKind: 1, color: "#522f1f" },
      { kind: "removeEntity", id: "rm-ent", label: t("editor.erase", "Erase"), color: "#64748b" },
    ],
  });

  let activeTool: Tool = toolsByCategory().terrain[0]!;

  // Build layout.
  const topBar = document.createElement("header");
  topBar.className = "me-top";

  const backBtn = makeBtn("me-btn me-icon-btn", t("a11y.back", "Back"), `<img src="hd/menu/back.webp" alt="">`, () => {
    saveLastCustomMap(map);
    close();
    callbacks.onClose();
  });
  const nameInput = document.createElement("input");
  nameInput.className = "me-name";
  nameInput.type = "text";
  nameInput.maxLength = 40;
  nameInput.value = map.name;
  nameInput.setAttribute("aria-label", t("editor.mapName", "Map name"));
  nameInput.addEventListener("input", () => {
    map.name = nameInput.value.trim() || "Custom map";
  });

  const undoBtn = makeBtn("me-btn me-sm-btn", t("editor.undo", "Undo"), "↶", () => undo());
  const redoBtn = makeBtn("me-btn me-sm-btn", t("editor.redo", "Redo"), "↷", () => redo());
  const modeBtn = makeBtn("me-btn me-sm-btn me-mode-btn", t("editor.mode", "Mode"), "✎", () => {
    mode = mode === "paint" ? "pan" : "paint";
    updateToolbar();
  });
  const playBtn = makeBtn("me-btn me-play-btn", t("editor.play", "Play"), `▶ ${t("editor.play", "Play")}`, () => launchMap());

  topBar.append(backBtn, nameInput, undoBtn, redoBtn, modeBtn, playBtn);

  // Canvas stage.
  const stage = document.createElement("div");
  stage.className = "me-stage";
  const canvas = document.createElement("canvas");
  canvas.className = "me-canvas";
  stage.append(canvas);

  const toast = document.createElement("div");
  toast.className = "me-toast";
  toast.hidden = true;
  stage.append(toast);

  // Floating quick controls (Zoom +/-, Import, Export).
  const quick = document.createElement("div");
  quick.className = "me-quick";
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".json,application/json";
  fileInput.hidden = true;
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = parseCustomMapJson(String(reader.result ?? ""));
        pushUndo();
        map = imported;
        nameInput.value = map.name;
        genTheme = map.theme;
        genAnimals = map.animals.length;
        genVillagers = Math.max(4, Math.min(18, map.units.filter(u => u.team === 0).length));
        fitView();
        render();
        showToast(t("editor.imported", "Map imported!"));
      } catch (err) {
        showToast(err instanceof Error ? err.message : t("editor.importError", "Invalid map file"));
      }
    };
    reader.readAsText(file);
  });

  quick.append(
    makeBtn("me-fab", t("editor.zoomIn", "Zoom in"), "+", () => zoomBy(1.25)),
    makeBtn("me-fab", t("editor.zoomOut", "Zoom out"), "−", () => zoomBy(0.8)),
    makeBtn("me-fab me-fab-wide", t("editor.import", "Import"), `↓`, () => fileInput.click()),
    makeBtn("me-fab me-fab-wide", t("editor.export", "Export"), `↑`, () => {
      downloadCustomMap(map);
      saveLastCustomMap(map);
      showToast(t("editor.exported", "Exported JSON"));
    }),
    fileInput,
  );
  stage.append(quick);

  // Bottom drawer.
  const drawer = document.createElement("footer");
  drawer.className = "me-drawer";
  const tabs = document.createElement("div");
  tabs.className = "me-tabs";
  const palette = document.createElement("div");
  palette.className = "me-palette";
  drawer.append(tabs, palette);

  overlay.append(topBar, stage, drawer);

  const ctx = canvas.getContext("2d")!;

  function showToast(msg: string): void {
    toast.textContent = msg;
    toast.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toast.hidden = true; }, 2200);
  }

  function pushUndo(): void {
    undoStack.push(cloneCustomMap(map));
    if (undoStack.length > 30) undoStack.shift();
    redoStack.length = 0;
    updateToolbar();
  }

  function undo(): void {
    const prev = undoStack.pop();
    if (!prev) return;
    redoStack.push(cloneCustomMap(map));
    map = prev;
    nameInput.value = map.name;
    fitViewIfNeeded();
    render();
    updateToolbar();
  }

  function redo(): void {
    const next = redoStack.pop();
    if (!next) return;
    undoStack.push(cloneCustomMap(map));
    map = next;
    nameInput.value = map.name;
    fitViewIfNeeded();
    render();
    updateToolbar();
  }

  function updateToolbar(): void {
    undoBtn.disabled = undoStack.length === 0;
    redoBtn.disabled = redoStack.length === 0;
    modeBtn.textContent = mode === "paint" ? "✎" : "✋";
    modeBtn.title = mode === "paint" ? t("editor.paintMode", "Paint mode") : t("editor.panMode", "Pan mode");
    modeBtn.classList.toggle("is-pan", mode === "pan");
  }

  function resizeCanvas(): void {
    const rect = stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function fitView(): void {
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    tilePx = Math.max(4, Math.min(28, Math.min(rect.width / map.width, rect.height / map.height)));
    camX = (rect.width - map.width * tilePx) / 2;
    camY = (rect.height - map.height * tilePx) / 2;
  }

  function fitViewIfNeeded(): void {
    const rect = stage.getBoundingClientRect();
    if (camX > rect.width || camY > rect.height || camX + map.width * tilePx < 0 || camY + map.height * tilePx < 0) {
      fitView();
    }
  }

  function zoomBy(factor: number, cx?: number, cy?: number): void {
    const rect = stage.getBoundingClientRect();
    const px = cx ?? rect.width / 2;
    const py = cy ?? rect.height / 2;
    const oldPx = tilePx;
    tilePx = Math.max(3, Math.min(36, tilePx * factor));
    const ratio = tilePx / oldPx;
    camX = px - (px - camX) * ratio;
    camY = py - (py - camY) * ratio;
    render();
  }

  function screenToTile(clientX: number, clientY: number): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor((clientX - rect.left - camX) / tilePx);
    const y = Math.floor((clientY - rect.top - camY) / tilePx);
    return { x, y };
  }

  function applyToolAt(tx: number, ty: number): boolean {
    if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
    let changed = false;

    if (activeTool.kind === "tile") {
      const half = Math.floor(brushSize / 2);
      for (let dy = -half; dy <= half; dy += 1) {
        for (let dx = -half; dx <= half; dx += 1) {
          const x = tx + dx;
          const y = ty + dy;
          if (x < 0 || y < 0 || x >= map.width || y >= map.height) continue;
          const idx = y * map.width + x;
          if (map.tiles[idx] !== activeTool.tile) {
            map.tiles[idx] = activeTool.tile;
            changed = true;
          }
        }
      }
    } else if (activeTool.kind === "building") {
      // Remove any building at the same spot.
      const existingIdx = map.buildings.findIndex(b => Math.hypot(b.x - tx, b.y - ty) < 1.5);
      if (existingIdx >= 0) map.buildings.splice(existingIdx, 1);
      if (map.buildings.length < 60) {
        map.buildings.push({
          team: activeTool.team,
          type: activeTool.type,
          x: Math.max(1, Math.min(map.width - 2, tx)),
          y: Math.max(1, Math.min(map.height - 2, ty)),
          level: activeTool.level,
        });
        changed = true;
      }
    } else if (activeTool.kind === "removeBuilding") {
      const idx = map.buildings.findIndex(b => Math.hypot(b.x - tx, b.y - ty) <= 2.2);
      if (idx >= 0) {
        map.buildings.splice(idx, 1);
        changed = true;
      }
    } else if (activeTool.kind === "unit") {
      const team = activeTool.team;
      const teamCount = map.units.filter(u => u.team === team).length;
      if (teamCount < 45) {
        map.units.push({
          team,
          x: Math.max(1, Math.min(map.width - 2, tx)),
          y: Math.max(1, Math.min(map.height - 2, ty)),
          age: activeTool.age,
          role: activeTool.role,
        });
        changed = true;
      }
    } else if (activeTool.kind === "animal") {
      if (map.animals.length < 22) {
        map.animals.push({
          kind: activeTool.animalKind,
          x: Math.max(1, Math.min(map.width - 2, tx)),
          y: Math.max(1, Math.min(map.height - 2, ty)),
        });
        changed = true;
      }
    } else if (activeTool.kind === "removeEntity") {
      const uiIdx = map.units.findIndex(u => Math.hypot(u.x - tx, u.y - ty) <= 1.8);
      if (uiIdx >= 0) {
        map.units.splice(uiIdx, 1);
        changed = true;
      } else {
        const aiIdx = map.animals.findIndex(a => Math.hypot(a.x - tx, a.y - ty) <= 1.8);
        if (aiIdx >= 0) {
          map.animals.splice(aiIdx, 1);
          changed = true;
        }
      }
    }
    return changed;
  }

  function render(): void {
    const rect = stage.getBoundingClientRect();
    ctx.fillStyle = "#1c1814";
    ctx.fillRect(0, 0, rect.width, rect.height);

    // Tiles
    const startX = Math.max(0, Math.floor(-camX / tilePx));
    const endX = Math.min(map.width, Math.ceil((rect.width - camX) / tilePx));
    const startY = Math.max(0, Math.floor(-camY / tilePx));
    const endY = Math.min(map.height, Math.ceil((rect.height - camY) / tilePx));

    for (let y = startY; y < endY; y += 1) {
      const py = camY + y * tilePx;
      for (let x = startX; x < endX; x += 1) {
        const tId = map.tiles[y * map.width + x] ?? 0;
        const px = camX + x * tilePx;
        ctx.fillStyle = tileColor(tId);
        ctx.fillRect(px, py, tilePx + 0.5, tilePx + 0.5);

        // Object glyphs for clarity at all zoom levels.
        if (tId >= 180 && tId <= 231) {
          ctx.fillStyle = "#244a1a";
          ctx.beginPath();
          ctx.arc(px + tilePx * 0.5, py + tilePx * 0.5, Math.max(1.5, tilePx * 0.36), 0, Math.PI * 2);
          ctx.fill();
        } else if (tId >= 175 && tId <= 177) {
          ctx.fillStyle = tId === 175 ? "#e11d48" : tId === 176 ? "#f97316" : "#a855f7";
          ctx.beginPath();
          ctx.arc(px + tilePx * 0.5, py + tilePx * 0.5, Math.max(2, tilePx * 0.34), 0, Math.PI * 2);
          ctx.fill();
        } else if (tId === TILE_BONE) {
          ctx.fillStyle = "#f5f0e1";
          ctx.fillRect(px + tilePx * 0.25, py + tilePx * 0.32, Math.max(2, tilePx * 0.5), Math.max(1.5, tilePx * 0.36));
        } else if (tId === TILE_FISH) {
          ctx.fillStyle = "#7dd3fc";
          ctx.beginPath();
          ctx.ellipse(px + tilePx * 0.5, py + tilePx * 0.5, Math.max(2, tilePx * 0.36), Math.max(1.2, tilePx * 0.2), 0, 0, Math.PI * 2);
          ctx.fill();
        } else if (tId >= 232 && tId <= 239) {
          ctx.fillStyle = "#fde047";
          ctx.fillRect(px + tilePx * 0.35, py + tilePx * 0.35, Math.max(1.5, tilePx * 0.3), Math.max(1.5, tilePx * 0.3));
        }
      }
    }

    // Light grid when zoomed in.
    if (tilePx >= 10) {
      ctx.strokeStyle = "rgba(0,0,0,0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = startX; x <= endX; x += 1) {
        const px = Math.floor(camX + x * tilePx) + 0.5;
        ctx.moveTo(px, camY + startY * tilePx);
        ctx.lineTo(px, camY + endY * tilePx);
      }
      for (let y = startY; y <= endY; y += 1) {
        const py = Math.floor(camY + y * tilePx) + 0.5;
        ctx.moveTo(camX + startX * tilePx, py);
        ctx.lineTo(camX + endX * tilePx, py);
      }
      ctx.stroke();
    }

    // Buildings
    for (const b of map.buildings) {
      const px = camX + b.x * tilePx;
      const py = camY + b.y * tilePx;
      const size = Math.max(8, tilePx * 1.9);
      ctx.fillStyle = b.team === 0 ? "#2563eb" : "#dc2626";
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.5;
      ctx.fillRect(px - size / 2 + tilePx / 2, py - size / 2 + tilePx / 2, size, size);
      ctx.strokeRect(px - size / 2 + tilePx / 2, py - size / 2 + tilePx / 2, size, size);
      if (size >= 14) {
        ctx.fillStyle = "#fff";
        ctx.font = `bold ${Math.max(8, Math.floor(size * 0.45))}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(BUILDING_SHORT[b.type] ?? BUILDING_NAMES[b.type]?.slice(0, 2).toUpperCase() ?? "?", px + tilePx / 2, py + tilePx / 2);
      }
    }

    // Animals
    for (const a of map.animals) {
      const px = camX + (a.x + 0.5) * tilePx;
      const py = camY + (a.y + 0.5) * tilePx;
      ctx.fillStyle = a.kind === 2 ? "#d6a46c" : a.kind === 0 ? "#7c4a26" : "#3f1f14";
      ctx.strokeStyle = "#fef3c7";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(3, tilePx * 0.4), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Units
    for (const u of map.units) {
      const px = camX + (u.x + 0.5) * tilePx;
      const py = camY + (u.y + 0.5) * tilePx;
      ctx.fillStyle = u.team === 0 ? (u.age >= 30 ? "#facc15" : "#38bdf8") : "#f87171";
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(3, tilePx * 0.36), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Border frame
    ctx.strokeStyle = "#c8a97e";
    ctx.lineWidth = 2;
    ctx.strokeRect(camX, camY, map.width * tilePx, map.height * tilePx);
  }

  function renderTabs(): void {
    tabs.replaceChildren();
    const list: { key: Category; label: string }[] = [
      { key: "terrain", label: t("editor.tabTerrain", "Terrain") },
      { key: "resources", label: t("editor.tabResources", "Resources") },
      { key: "buildings", label: t("editor.tabBuildings", "Buildings") },
      { key: "entities", label: t("editor.tabEntities", "Units") },
      { key: "settings", label: t("editor.tabGenerate", "Generate") },
    ];
    for (const item of list) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "me-tab" + (category === item.key ? " is-active" : "");
      btn.textContent = item.label;
      btn.addEventListener("click", () => {
        category = item.key;
        renderTabs();
        renderPalette();
      });
      tabs.append(btn);
    }
  }

  function renderPalette(): void {
    palette.replaceChildren();
    if (category === "settings") {
      renderSettingsPanel();
      return;
    }

    const tools = toolsByCategory()[category];
    const row = document.createElement("div");
    row.className = "me-tool-row";
    for (const tool of tools) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "me-tool" + (activeTool.id === tool.id ? " is-active" : "");
      const swatch = document.createElement("span");
      swatch.className = "me-swatch";
      swatch.style.background = tool.color;
      const lbl = document.createElement("span");
      lbl.textContent = tool.label;
      btn.append(swatch, lbl);
      btn.addEventListener("click", () => {
        activeTool = tool;
        mode = "paint";
        updateToolbar();
        renderPalette();
      });
      row.append(btn);
    }
    palette.append(row);

    if (activeTool.kind === "tile") {
      const brushRow = document.createElement("div");
      brushRow.className = "me-brush-row";
      const lbl = document.createElement("span");
      lbl.className = "me-brush-label";
      lbl.textContent = t("editor.brush", "Brush:");
      brushRow.append(lbl);
      for (const s of [1, 3, 5] as const) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "me-brush-btn" + (brushSize === s ? " is-active" : "");
        b.textContent = `${s}×${s}`;
        b.addEventListener("click", () => {
          brushSize = s;
          renderPalette();
        });
        brushRow.append(b);
      }
      palette.append(brushRow);
    }
  }

  function renderSettingsPanel(): void {
    const panel = document.createElement("div");
    panel.className = "me-settings";

    // Theme + Size row
    const topRow = document.createElement("div");
    topRow.className = "me-set-row";

    const themeSel = document.createElement("select");
    themeSel.className = "me-select";
    for (const th of ["meadow", "lake", "desert", "island"] as CustomMapTheme[]) {
      const opt = document.createElement("option");
      opt.value = th;
      opt.textContent = t(`editor.theme_${th}`, th[0]!.toUpperCase() + th.slice(1));
      opt.selected = genTheme === th;
      themeSel.append(opt);
    }
    themeSel.addEventListener("change", () => { genTheme = themeSel.value as CustomMapTheme; });

    const sizeSel = document.createElement("select");
    sizeSel.className = "me-select";
    SIZE_PRESETS.forEach((p, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      opt.textContent = p.label;
      opt.selected = idx === genSizeIdx;
      sizeSel.append(opt);
    });
    sizeSel.addEventListener("change", () => { genSizeIdx = Number(sizeSel.value); });

    const seedWrap = document.createElement("div");
    seedWrap.className = "me-seed-wrap";
    const seedIn = document.createElement("input");
    seedIn.className = "me-num";
    seedIn.type = "number";
    seedIn.value = String(genSeed);
    seedIn.title = t("editor.seed", "Seed");
    seedIn.addEventListener("change", () => { genSeed = Number(seedIn.value) || 0; });
    const diceBtn = makeBtn("me-btn me-sm-btn", t("editor.randomSeed", "Random seed"), "🎲", () => {
      genSeed = Math.floor(Math.random() * 99999);
      seedIn.value = String(genSeed);
    });
    seedWrap.append(seedIn, diceBtn);

    topRow.append(themeSel, sizeSel, seedWrap);

    // Counts row (density, animals, villagers)
    const countRow = document.createElement("div");
    countRow.className = "me-set-row";
    countRow.append(
      makeNumField(t("editor.resources", "Density"), genDensity, 1, 3, v => { genDensity = v; }),
      makeNumField(t("editor.animals", "Animals"), genAnimals, 0, 20, v => { genAnimals = v; }),
      makeNumField(t("editor.villagers", "Villagers"), genVillagers, 4, 18, v => { genVillagers = v; }),
    );

    // Starting stock row
    const stockRow = document.createElement("div");
    stockRow.className = "me-set-row me-stock-row";
    const stockLabels = [
      t("editor.cooked", "Cooked"),
      t("editor.raw", "Raw"),
      t("editor.wood", "Wood"),
      t("editor.stone", "Stone"),
      t("editor.bone", "Bone"),
    ];
    stockLabels.forEach((lbl, idx) => {
      stockRow.append(
        makeNumField(lbl, map.stock[idx] ?? 0, 0, 500, v => {
          const next = [...map.stock] as TribeStock;
          next[idx] = v;
          map.stock = next;
        }),
      );
    });

    const genBtn = makeBtn("me-btn me-gen-btn", t("editor.generate", "Generate Map"), `✦ ${t("editor.generate", "Generate Map")}`, () => {
      const preset = SIZE_PRESETS[genSizeIdx] ?? SIZE_PRESETS[1];
      pushUndo();
      map = generateCustomMap({
        name: nameInput.value.trim() || `Custom ${genTheme}`,
        width: preset.w,
        height: preset.h,
        theme: genTheme,
        seed: genSeed,
        resourceDensity: genDensity,
        animalCount: genAnimals,
        villagerCount: genVillagers,
        stock: map.stock,
      });
      nameInput.value = map.name;
      genSeed = Math.floor(Math.random() * 99999);
      seedIn.value = String(genSeed);
      fitView();
      render();
      showToast(t("editor.generated", "New map generated!"));
    });

    panel.append(topRow, countRow, stockRow, genBtn);
    palette.append(panel);
  }

  function makeNumField(label: string, value: number, min: number, max: number, onChange: (v: number) => void): HTMLElement {
    const wrap = document.createElement("label");
    wrap.className = "me-field";
    const span = document.createElement("span");
    span.textContent = label;
    const input = document.createElement("input");
    input.type = "number";
    input.className = "me-num";
    input.min = String(min);
    input.max = String(max);
    input.value = String(value);
    input.addEventListener("change", () => {
      const v = Math.max(min, Math.min(max, Math.round(Number(input.value) || min)));
      input.value = String(v);
      onChange(v);
    });
    wrap.append(span, input);
    return wrap;
  }

  function launchMap(): void {
    const hasPlayerBuilding = map.buildings.some(b => b.team === 0);
    const hasPlayerUnit = map.units.some(u => u.team === 0);
    if (!hasPlayerBuilding || !hasPlayerUnit) {
      showToast(t("editor.needCamp", "Place at least 1 Player Camp/Store and 1 Villager"));
      return;
    }
    saveLastCustomMap(map);
    const ready = cloneCustomMap(map);
    close();
    callbacks.onPlay(ready);
  }

  // Pointer & pinch-zoom handling.
  const pointers = new Map<number, { x: number; y: number }>();
  let painting = false;
  let panning = false;
  let lastPanX = 0;
  let lastPanY = 0;
  let lastPinchDist = 0;

  const onPointerDown = (e: PointerEvent) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      painting = false;
      panning = false;
      const pts = [...pointers.values()];
      lastPinchDist = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
      lastPanX = (pts[0]!.x + pts[1]!.x) / 2;
      lastPanY = (pts[0]!.y + pts[1]!.y) / 2;
      return;
    }

    if (e.button === 1 || mode === "pan") {
      panning = true;
      lastPanX = e.clientX;
      lastPanY = e.clientY;
      return;
    }

    const pt = screenToTile(e.clientX, e.clientY);
    pushUndo();
    painting = true;
    if (applyToolAt(pt.x, pt.y)) render();
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
      const midX = (pts[0]!.x + pts[1]!.x) / 2;
      const midY = (pts[0]!.y + pts[1]!.y) / 2;
      camX += midX - lastPanX;
      camY += midY - lastPanY;
      lastPanX = midX;
      lastPanY = midY;
      if (lastPinchDist > 10 && dist > 10) {
        const rect = canvas.getBoundingClientRect();
        zoomBy(dist / lastPinchDist, midX - rect.left, midY - rect.top);
      } else {
        render();
      }
      lastPinchDist = dist;
      return;
    }

    if (panning) {
      camX += e.clientX - lastPanX;
      camY += e.clientY - lastPanY;
      lastPanX = e.clientX;
      lastPanY = e.clientY;
      render();
      return;
    }

    if (painting && activeTool.kind === "tile") {
      const pt = screenToTile(e.clientX, e.clientY);
      if (applyToolAt(pt.x, pt.y)) render();
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) lastPinchDist = 0;
    if (pointers.size === 0) {
      painting = false;
      panning = false;
    }
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoomBy(e.deltaY < 0 ? 1.15 : 0.87, e.clientX - rect.left, e.clientY - rect.top);
  };

  const onResize = () => {
    resizeCanvas();
    fitViewIfNeeded();
    render();
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("resize", onResize);

  // Init.
  renderTabs();
  renderPalette();
  updateToolbar();
  resizeCanvas();
  fitView();
  render();

  function close(): void {
    window.clearTimeout(toastTimer);
    window.removeEventListener("resize", onResize);
    overlay.remove();
  }

  return close;
}

function makeBtn(cls: string, label: string, html: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.setAttribute("aria-label", label);
  b.innerHTML = html;
  b.addEventListener("click", onClick);
  return b;
}
