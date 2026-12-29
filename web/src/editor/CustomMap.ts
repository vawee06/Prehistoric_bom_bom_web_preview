/**
 * Custom map data format, JSON import/export validation, and procedural map generator.
 *
 * Uses the original game's confirmed tile IDs (see LegacyMapOverlay.ts and table 194):
 * - Grass (walkable): 0, 1, 2
 * - Dirt / clearing (walkable): 3, 4, 5
 * - Sand / shore (walkable): 9, 10, 11
 * - Water (blocked): 29, 30, 33, 34, 37, 38 (33/34/37/38 support adjacent fishing spots)
 * - Rock / cliff (blocked): 42, 43, 44
 * - Stone deposit (gatherable, blocked): 63..75
 * - Berry bushes (special tiles): 175, 176, 177
 * - Bone / resource 4 (special tile): 178
 * - Fish spot (special tile in water): 179
 * - Trees / forest (gatherable wood, blocked): 180..200
 * - Decorations (ground props): 232, 233, 234, 235
 */

export const CUSTOM_MAP_VERSION = 1;
/** Host mission index used when launching a user-created map (shares custom map rules q >= 7). */
export const CUSTOM_MAP_HOST_MISSION = 11;
export const CUSTOM_MAP_STORAGE_KEY = "pt.customMap";

export type CustomMapTheme = "meadow" | "lake" | "desert" | "island";

export interface CustomMapBuilding {
  team: 0 | 1;
  /** Original building kind: 0 Armoury, 1 Gym, 2 Hut, 3 Chief's hut, 4 Kitchen, 5 Range, 6 Store, 7 Disco, 8 Sanctuary, 9 Pia, 10 Nursery, 11 Tower. */
  type: number;
  x: number;
  y: number;
  level: number;
}

export interface CustomMapUnit {
  team: 0 | 1;
  x: number;
  y: number;
  age: number;
  /** Passed as `(first >> 1)` to onCreateRecord (e.g. 0 male, 1 female/worker, 2 female, 3 chief for team 0). */
  role: number;
}

export interface CustomMapAnimal {
  /** 0 = boar/wolf, 1 = predator, 2 = deer (passive). */
  kind: 0 | 1 | 2;
  x: number;
  y: number;
}

/** [cookedFood, rawFood, wood, stone, bone] */
export type TribeStock = [number, number, number, number, number];

export interface CustomMapData {
  version: number;
  name: string;
  width: number;
  height: number;
  theme: CustomMapTheme;
  /** Row-major tile IDs (0..255), length === width * height. */
  tiles: number[];
  buildings: CustomMapBuilding[];
  units: CustomMapUnit[];
  animals: CustomMapAnimal[];
  stock: TribeStock;
  enemyStock: TribeStock;
}

export interface CustomMapGenOptions {
  name?: string;
  width: number;
  height: number;
  theme: CustomMapTheme;
  seed: number;
  resourceDensity: number; // 1..3
  animalCount: number; // 0..20
  villagerCount: number; // 4..18
  stock: TribeStock;
  /** When true (2P online matches), both teams get identical starting bases, units, and stock. */
  symmetrical?: boolean;
}

export const TILE_GRASS = 0;
export const TILE_DIRT = 3;
export const TILE_SAND = 9;
export const TILE_WATER = 33;
export const TILE_ROCK = 42;
export const TILE_STONE = 69;
export const TILE_BERRY_1 = 175;
export const TILE_BERRY_2 = 176;
export const TILE_BERRY_3 = 177;
export const TILE_BONE = 178;
export const TILE_FISH = 179;
export const TILE_TREE = 183;
export const TILE_DECO = 232;

const MAX_DIM = 96;
const MIN_DIM = 32;

export const BUILDING_NAMES: Record<number, string> = {
  0: "armoury",
  1: "gym",
  2: "hut",
  3: "chiefsHut",
  4: "kitchen",
  5: "range",
  6: "store",
  7: "disco",
  8: "sanctuary",
  9: "pia",
  10: "nursery",
  11: "tower",
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** Simple deterministic Mulberry32 PRNG. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth 2D value noise using a seeded permutation. */
function makeNoise(seed: number): (x: number, y: number, scale: number) => number {
  const rng = makeRng(seed ^ 0x9e3779b9);
  const grid = new Float32Array(32 * 32);
  for (let i = 0; i < grid.length; i += 1) grid[i] = rng();
  const sample = (gx: number, gy: number) => grid[((gy & 31) * 32) + (gx & 31)] ?? 0;
  return (x: number, y: number, scale: number) => {
    const sx = x / scale;
    const sy = y / scale;
    const ix = Math.floor(sx);
    const iy = Math.floor(sy);
    const fx = sx - ix;
    const fy = sy - iy;
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const a = sample(ix, iy);
    const b = sample(ix + 1, iy);
    const c = sample(ix, iy + 1);
    const d = sample(ix + 1, iy + 1);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  };
}

function clearCircle(tiles: number[], w: number, h: number, cx: number, cy: number, radius: number, tile: number): void {
  const r2 = radius * radius;
  for (let y = Math.max(1, cy - radius); y < Math.min(h - 1, cy + radius + 1); y += 1) {
    for (let x = Math.max(1, cx - radius); x < Math.min(w - 1, cx + radius + 1); x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r2) tiles[y * w + x] = tile;
    }
  }
}

function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

/** Generate a playable custom map with starting camps, resources, animals, and decorations. */
export function generateCustomMap(opts: CustomMapGenOptions): CustomMapData {
  const width = clampInt(opts.width, MIN_DIM, MAX_DIM, 64);
  const height = clampInt(opts.height, MIN_DIM, MAX_DIM, 64);
  const seed = clampInt(opts.seed, 0, 2147483647, Math.floor(Math.random() * 100000));
  const density = clampInt(opts.resourceDensity, 1, 3, 2);
  const animalCount = clampInt(opts.animalCount, 0, 20, 8);
  const villagerCount = clampInt(opts.villagerCount, 4, 18, 10);
  const rng = makeRng(seed);
  const noise = makeNoise(seed);

  const tiles = new Array<number>(width * height).fill(TILE_GRASS);
  const pCampX = Math.max(10, Math.round(width * 0.2));
  const pCampY = Math.max(10, Math.round(height * 0.72));
  const eCampX = Math.min(width - 12, Math.round(width * 0.78));
  const eCampY = Math.min(height - 12, Math.round(height * 0.26));

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        tiles[idx] = opts.theme === "island" ? TILE_WATER : TILE_ROCK;
        continue;
      }
      const n1 = noise(x, y, 10);
      const n2 = noise(x + 17, y + 31, 4.5);
      const elevation = n1 * 0.72 + n2 * 0.28;
      const nx = (x / width) * 2 - 1;
      const ny = (y / height) * 2 - 1;
      const radial = Math.hypot(nx, ny);

      let tile = TILE_GRASS;
      if (opts.theme === "meadow") {
        if (elevation < 0.24) tile = TILE_WATER;
        else if (elevation < 0.31) tile = TILE_SAND;
        else if (elevation > 0.78) tile = TILE_ROCK;
        else if (elevation > 0.62) tile = TILE_DIRT;
        else tile = rng() < 0.12 ? 1 : rng() < 0.06 ? 2 : TILE_GRASS;
      } else if (opts.theme === "lake") {
        const lake = 1 - Math.hypot(nx * 1.15, ny * 1.15) * 1.65 + (elevation - 0.5) * 0.45;
        if (lake > 0.36) tile = TILE_WATER;
        else if (lake > 0.23) tile = TILE_SAND;
        else if (elevation > 0.79) tile = TILE_ROCK;
        else if (elevation > 0.64) tile = TILE_DIRT;
        else tile = rng() < 0.12 ? 1 : TILE_GRASS;
      } else if (opts.theme === "desert") {
        if (elevation < 0.16 && Math.hypot(nx, ny) < 0.45) tile = TILE_WATER;
        else if (elevation > 0.74) tile = TILE_ROCK;
        else if (elevation > 0.46) tile = TILE_SAND;
        else tile = rng() < 0.35 ? TILE_DIRT : TILE_SAND;
      } else {
        // island
        const land = 1 - radial + (elevation - 0.5) * 0.42;
        if (land < 0.14) tile = TILE_WATER;
        else if (land < 0.24) tile = TILE_SAND;
        else if (elevation > 0.80) tile = TILE_ROCK;
        else if (elevation > 0.62) tile = TILE_DIRT;
        else tile = rng() < 0.14 ? 1 : TILE_GRASS;
      }
      tiles[idx] = tile;
    }
  }

  // Ensure both camps sit on open walkable terrain.
  const baseTile = opts.theme === "desert" ? TILE_SAND : TILE_GRASS;
  clearCircle(tiles, width, height, pCampX, pCampY, 7, baseTile);
  clearCircle(tiles, width, height, eCampX, eCampY, 8, baseTile);

  // Carve a gentle walkable path connecting the camps so units can always reach each other.
  const steps = Math.max(width, height) * 2;
  for (let s = 0; s <= steps; s += 1) {
    const t = s / steps;
    const px = Math.round(pCampX + (eCampX - pCampX) * t + Math.sin(t * Math.PI * 2) * 3);
    const py = Math.round(pCampY + (eCampY - pCampY) * t + Math.cos(t * Math.PI * 2) * 2);
    clearCircle(tiles, width, height, px, py, 2, opts.theme === "desert" ? TILE_DIRT : TILE_DIRT);
  }

  const isNearCamp = (x: number, y: number, pad = 6) =>
    dist(x, y, pCampX, pCampY) < pad || dist(x, y, eCampX, eCampY) < pad;

  const isWalkableBase = (t: number) => t === TILE_GRASS || t === 1 || t === 2 || t === TILE_DIRT || t === TILE_SAND;

  // Scatter forests, stone deposits, decorations, berries, bones, and fish.
  const treeChance = 0.045 * density;
  const stoneChance = 0.012 * density;
  const decoChance = 0.018;
  for (let y = 2; y < height - 2; y += 1) {
    for (let x = 2; x < width - 2; x += 1) {
      const idx = y * width + x;
      const t = tiles[idx]!;
      if (t === TILE_WATER && rng() < 0.025 * density) {
        // Only place fish near shoreline (water adjacent to land).
        const adj = [tiles[idx - 1], tiles[idx + 1], tiles[idx - width], tiles[idx + width]];
        if (adj.some(a => a !== undefined && isWalkableBase(a))) tiles[idx] = TILE_FISH;
        continue;
      }
      if (!isWalkableBase(t) || isNearCamp(x, y, 7)) continue;
      const n = noise(x + 9, y + 5, 5.5);
      if (n > 0.56 && rng() < treeChance * 2.2) {
        tiles[idx] = 180 + Math.floor(rng() * 12);
      } else if (n < 0.34 && rng() < stoneChance * 2.5) {
        tiles[idx] = 63 + Math.floor(rng() * 13);
      } else if (rng() < decoChance) {
        tiles[idx] = TILE_DECO + Math.floor(rng() * 4);
      }
    }
  }

  // Guarantee a small starter grove, stone cluster, and 3 berry bushes near player camp.
  const placeNearby = (cx: number, cy: number, minR: number, maxR: number, tile: number) => {
    for (let tries = 0; tries < 40; tries += 1) {
      const angle = rng() * Math.PI * 2;
      const r = minR + rng() * (maxR - minR);
      const x = clampInt(cx + Math.cos(angle) * r, 2, width - 3, cx);
      const y = clampInt(cy + Math.sin(angle) * r, 2, height - 3, cy);
      if (isWalkableBase(tiles[y * width + x]!)) {
        tiles[y * width + x] = tile;
        return;
      }
    }
  };

  placeNearby(pCampX, pCampY, 5, 9, TILE_BERRY_1);
  placeNearby(pCampX, pCampY, 6, 10, TILE_BERRY_2);
  placeNearby(pCampX, pCampY, 6, 11, TILE_BERRY_3);
  placeNearby(pCampX, pCampY, 8, 12, TILE_BONE);
  for (let i = 0; i < 4; i += 1) placeNearby(pCampX, pCampY, 7, 13, TILE_TREE + (i % 4));
  for (let i = 0; i < 3; i += 1) placeNearby(pCampX, pCampY, 8, 13, TILE_STONE);
  if (opts.symmetrical) {
    placeNearby(eCampX, eCampY, 5, 9, TILE_BERRY_1);
    placeNearby(eCampX, eCampY, 6, 10, TILE_BERRY_2);
    placeNearby(eCampX, eCampY, 6, 11, TILE_BERRY_3);
    placeNearby(eCampX, eCampY, 8, 12, TILE_BONE);
    for (let i = 0; i < 4; i += 1) placeNearby(eCampX, eCampY, 7, 13, TILE_TREE + (i % 4));
    for (let i = 0; i < 3; i += 1) placeNearby(eCampX, eCampY, 8, 13, TILE_STONE);
  }

  // Scatter extra berry bushes & bone piles across the map.
  const extraFood = 3 * density;
  for (let i = 0; i < extraFood; i += 1) {
    const x = 3 + Math.floor(rng() * (width - 6));
    const y = 3 + Math.floor(rng() * (height - 6));
    if (isWalkableBase(tiles[y * width + x]!) && !isNearCamp(x, y, 5)) {
      tiles[y * width + x] = 175 + (i % 4);
    }
  }

  // Starting buildings: symmetrical Chief's hut + Store for 2P online, or standard CPU base for 1P.
  const buildings: CustomMapBuilding[] = opts.symmetrical
    ? [
        { team: 0, type: 3, x: pCampX, y: pCampY - 2, level: 1 }, // Player 1 Chief's hut
        { team: 0, type: 6, x: pCampX - 3, y: pCampY + 2, level: 1 }, // Player 1 Store
        { team: 1, type: 3, x: eCampX, y: eCampY - 2, level: 1 }, // Player 2 Chief's hut
        { team: 1, type: 6, x: eCampX + 3, y: eCampY + 2, level: 1 }, // Player 2 Store
      ]
    : [
        { team: 0, type: 3, x: pCampX, y: pCampY - 2, level: 1 }, // Chief's hut
        { team: 0, type: 6, x: pCampX - 3, y: pCampY + 2, level: 1 }, // Store
        { team: 1, type: 6, x: eCampX, y: eCampY, level: 1 }, // Enemy Store
        { team: 1, type: 2, x: eCampX - 4, y: eCampY - 2, level: 2 }, // Enemy Hut
        { team: 1, type: 2, x: eCampX + 3, y: eCampY + 3, level: 1 }, // Enemy Hut
        { team: 1, type: 0, x: eCampX - 3, y: eCampY + 4, level: 2 }, // Enemy Armoury
        { team: 1, type: 11, x: eCampX - 6, y: eCampY + 2, level: 2 }, // Enemy Tower
      ];

  // Starting units: identical Chief + villagerCount for both teams in 2P symmetrical mode.
  const units: CustomMapUnit[] = [
    { team: 0, x: pCampX, y: pCampY + 3, age: 35, role: 3 }, // Chief
  ];
  for (let i = 0; i < villagerCount; i += 1) {
    const col = (i % 4) - 2;
    const row = Math.floor(i / 4) + 1;
    units.push({
      team: 0,
      x: clampInt(pCampX + col, 2, width - 3, pCampX),
      y: clampInt(pCampY + row, 2, height - 3, pCampY),
      age: 14 + Math.floor(rng() * 10),
      role: i % 2 === 0 ? 2 : 1,
    });
  }
  if (opts.symmetrical) {
    units.push({ team: 1, x: eCampX, y: eCampY + 3, age: 35, role: 3 }); // Player 2 Chief
    for (let i = 0; i < villagerCount; i += 1) {
      const col = (i % 4) - 2;
      const row = Math.floor(i / 4) + 1;
      units.push({
        team: 1,
        x: clampInt(eCampX + col, 2, width - 3, eCampX),
        y: clampInt(eCampY + row, 2, height - 3, eCampY),
        age: 14 + Math.floor(rng() * 10),
        role: i % 2 === 0 ? 2 : 1,
      });
    }
  } else {
    const enemyUnits = 8;
    for (let i = 0; i < enemyUnits; i += 1) {
      const col = (i % 4) - 2;
      const row = Math.floor(i / 4) + 1;
      units.push({
        team: 1,
        x: clampInt(eCampX + col, 2, width - 3, eCampX),
        y: clampInt(eCampY + row, 2, height - 3, eCampY),
        age: 14 + Math.floor(rng() * 12),
        role: 2,
      });
    }
  }

  // Animals scattered on open land.
  const animals: CustomMapAnimal[] = [];
  for (let i = 0; i < animalCount; i += 1) {
    for (let tries = 0; tries < 25; tries += 1) {
      const x = 4 + Math.floor(rng() * (width - 8));
      const y = 4 + Math.floor(rng() * (height - 8));
      if (isWalkableBase(tiles[y * width + x]!) && !isNearCamp(x, y, 10)) {
        const kind: 0 | 1 | 2 = i % 3 === 0 ? 2 : i % 3 === 1 ? 0 : 1;
        animals.push({ kind, x, y });
        break;
      }
    }
  }

  const stock: TribeStock = [
    clampInt(opts.stock[0], 0, 500, 0),
    clampInt(opts.stock[1], 0, 500, 15),
    clampInt(opts.stock[2], 0, 500, 25),
    clampInt(opts.stock[3], 0, 500, 15),
    clampInt(opts.stock[4], 0, 500, 8),
  ];

  return {
    version: CUSTOM_MAP_VERSION,
    name: (opts.name ?? "").trim() || `Custom ${opts.theme} ${seed % 1000}`,
    width,
    height,
    theme: opts.theme,
    tiles,
    buildings,
    units,
    animals,
    stock,
    enemyStock: opts.symmetrical ? [...stock] as TribeStock : [1000, 2000, 2000, 2000, 2000],
  };
}

/** Validate and normalize an imported JSON object into a safe CustomMapData. */
export function parseCustomMapJson(text: string): CustomMapData {
  const raw = JSON.parse(text) as Partial<CustomMapData>;
  if (!raw || typeof raw !== "object") throw new Error("Invalid map JSON");
  const width = clampInt(raw.width, MIN_DIM, MAX_DIM, 64);
  const height = clampInt(raw.height, MIN_DIM, MAX_DIM, 64);
  if (!Array.isArray(raw.tiles) || raw.tiles.length !== width * height) {
    throw new Error(`Expected ${width * height} tiles for a ${width}×${height} map`);
  }
  const tiles = raw.tiles.map(v => clampInt(v, 0, 255, TILE_GRASS));
  const theme: CustomMapTheme =
    raw.theme === "lake" || raw.theme === "desert" || raw.theme === "island" ? raw.theme : "meadow";

  const buildings: CustomMapBuilding[] = Array.isArray(raw.buildings)
    ? raw.buildings.slice(0, 60).map(b => ({
        team: b?.team === 1 ? 1 : 0,
        type: clampInt(b?.type, 0, 11, 2),
        x: clampInt(b?.x, 1, width - 2, 10),
        y: clampInt(b?.y, 1, height - 2, 10),
        level: clampInt(b?.level, 1, 3, 1),
      }))
    : [];

  const units: CustomMapUnit[] = Array.isArray(raw.units)
    ? raw.units.slice(0, 96).map(u => ({
        team: u?.team === 1 ? 1 : 0,
        x: clampInt(u?.x, 1, width - 2, 10),
        y: clampInt(u?.y, 1, height - 2, 10),
        age: clampInt(u?.age, 1, 60, 18),
        role: clampInt(u?.role, 0, 7, 2),
      }))
    : [];

  const animals: CustomMapAnimal[] = Array.isArray(raw.animals)
    ? raw.animals.slice(0, 22).map(a => ({
        kind: (a?.kind === 1 ? 1 : a?.kind === 2 ? 2 : 0) as 0 | 1 | 2,
        x: clampInt(a?.x, 1, width - 2, 10),
        y: clampInt(a?.y, 1, height - 2, 10),
      }))
    : [];

  const toStock = (s: unknown, fallback: TribeStock): TribeStock => {
    if (!Array.isArray(s)) return [...fallback] as TribeStock;
    return [
      clampInt(s[0], 0, 5000, fallback[0]),
      clampInt(s[1], 0, 5000, fallback[1]),
      clampInt(s[2], 0, 5000, fallback[2]),
      clampInt(s[3], 0, 5000, fallback[3]),
      clampInt(s[4], 0, 5000, fallback[4]),
    ];
  };

  return {
    version: CUSTOM_MAP_VERSION,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 40) : "Imported map",
    width,
    height,
    theme,
    tiles,
    buildings,
    units,
    animals,
    stock: toStock(raw.stock, [0, 15, 25, 15, 8]),
    enemyStock: toStock(raw.enemyStock, [1000, 2000, 2000, 2000, 2000]),
  };
}

export function exportCustomMapJson(map: CustomMapData): string {
  return JSON.stringify(map);
}

export function downloadCustomMap(map: CustomMapData): void {
  const slug = map.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "custom-map";
  const blob = new Blob([exportCustomMapJson(map)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${slug}.ptmap.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function saveLastCustomMap(map: CustomMapData): void {
  try {
    localStorage.setItem(CUSTOM_MAP_STORAGE_KEY, exportCustomMapJson(map));
  } catch { /* storage unavailable or quota exceeded */ }
}

export function loadLastCustomMap(): CustomMapData | null {
  try {
    const raw = localStorage.getItem(CUSTOM_MAP_STORAGE_KEY);
    if (!raw) return null;
    return parseCustomMapJson(raw);
  } catch {
    return null;
  }
}

export function cloneCustomMap(map: CustomMapData): CustomMapData {
  return {
    ...map,
    tiles: [...map.tiles],
    buildings: map.buildings.map(b => ({ ...b })),
    units: map.units.map(u => ({ ...u })),
    animals: map.animals.map(a => ({ ...a })),
    stock: [...map.stock] as TribeStock,
    enemyStock: [...map.enemyStock] as TribeStock,
  };
}
