import type { LegacyRuntimeState } from "../../core/LegacyRuntimeState";
import {
  BLD_KIND,
  BLD_OWNER,
  BLD_WORK,
  BLD_WORKERS,
  BLD_X,
  BLD_Y,
  RES_KIND,
  UNIT_AGE,
  UNIT_CARRY_AMOUNT,
  UNIT_FLAGS,
  UNIT_HAPPINESS,
  UNIT_HELD_ITEM,
  UNIT_HP,
  UNIT_JOB_TYPE,
  UNIT_ORDER,
  UNIT_SAVED_TYPE,
  UNIT_SLOT,
  UNIT_TYPE,
  UNIT_X,
  UNIT_Y,
} from "../../core/DenseLayout";
import { price } from "../../ui/BuildingStatus";
import { siteCrew } from "../../ui/WorkOrders";

const PLAYER_KEY = "pt.autoAi.player";
const ENEMY_KEY = "pt.autoAi.enemy";
/** Ticks between AI scans (~2s at 8 ticks/s). */
const SCAN_INTERVAL = 16;
/** After a manual player command, keep Auto-AI off that unit for at least ~15s if it becomes idle. */
const MANUAL_HOLD_TICKS = 120;
/** Wait between placing new expansion buildings (~8s). */
const BUILD_COOLDOWN_TICKS = 64;
/** Avoid sending a second worker to the same building while the first walks over (~6s). */
const JOB_ASSIGN_COOLDOWN_TICKS = 48;
/** Max radius to search for resources around a villager. */
const SEARCH_RADIUS = 28;

/** Staffed economy/support buildings that need a dedicated owner/worker inside. */
const STAFFED_BUILDING_PRIORITY = [4, 0, 8] as const; // Kitchen, Armoury, Sanctuary
/** Training buildings idle villagers can use when economy is staffed. */
const TRAINING_BUILDINGS = [1, 5, 9] as const; // Gym, Range, Pia center

export interface AutoAiSettings {
  player: boolean;
  enemy: boolean;
}

const readBool = (key: string): boolean => {
  try { return localStorage.getItem(key) === "1"; } catch { return false; }
};
const writeBool = (key: string, value: boolean): void => {
  try { localStorage.setItem(key, value ? "1" : "0"); } catch { /* ignore */ }
};

export class AutoAiController {
  private playerEnabled = readBool(PLAYER_KEY);
  private enemyEnabled = readBool(ENEMY_KEY);
  private lastScanTick = -999;
  private readonly lastBuildTick: [number, number] = [-999, -999];
  private readonly manualHoldUntil = new Map<number, number>();
  private readonly buildingAssignUntil = new Map<number, number>();

  get player(): boolean { return this.playerEnabled; }
  get enemy(): boolean { return this.enemyEnabled; }

  setPlayer(enabled: boolean): void {
    this.playerEnabled = enabled;
    writeBool(PLAYER_KEY, enabled);
    if (enabled) this.lastScanTick = -999;
  }

  setEnemy(enabled: boolean): void {
    this.enemyEnabled = enabled;
    writeBool(ENEMY_KEY, enabled);
    if (enabled) this.lastScanTick = -999;
  }

  /** Record that the player manually ordered specific unit(s) so Auto-AI respects the interruption. */
  interruptUnits(rt: LegacyRuntimeState, ids: Iterable<number>): void {
    const until = (rt.game.missionFrame ?? 0) + MANUAL_HOLD_TICKS;
    for (const id of ids) {
      if (id >= 1 && id <= 100) this.manualHoldUntil.set(id, until);
    }
  }

  reset(): void {
    this.manualHoldUntil.clear();
    this.buildingAssignUntil.clear();
    this.lastBuildTick[0] = -999;
    this.lastBuildTick[1] = -999;
    this.lastScanTick = -999;
  }

  /** Called once per gameplay tick from main.ts when loopMode === 1. */
  step(rt: LegacyRuntimeState): void {
    if (!this.playerEnabled && !this.enemyEnabled) return;
    if (rt.game.loopMode !== 1 || !rt.activeMap) return;
    const tick = rt.game.missionFrame ?? 0;
    if (tick - this.lastScanTick < SCAN_INTERVAL) return;
    this.lastScanTick = tick;

    if (this.playerEnabled) this.runTeam(rt, 0, tick);
    if (this.enemyEnabled) this.runTeam(rt, 1, tick);
  }

  private runTeam(rt: LegacyRuntimeState, team: 0 | 1, tick: number): void {
    // 1. Expansion: place the next needed building when affordable and no site is open.
    this.tryExpand(rt, team, tick);

    // 2. Collect idle adult villagers for this team.
    const startId = team === 0 ? 1 : 51;
    const endId = team === 0 ? 50 : 100;
    const e = rt.denseState;
    const idleIds: number[] = [];
    let livingAdults = 0;
    for (let id = startId; id <= endId; id += 1) {
      if ((e[UNIT_HP + id] ?? 0) > 0 && (e[UNIT_AGE + id] ?? 0) >= 12) livingAdults += 1;
      if (this.isAutoCandidate(rt, id, tick)) idleIds.push(id);
    }
    if (idleIds.length === 0) return;

    const assigned = new Set<number>();

    // 3. Assign idle villagers to open construction sites first (keeps expansion moving).
    const openSites = this.findOpenSites(rt, team);
    for (const site of openSites) {
      for (const id of idleIds) {
        if (assigned.has(id)) continue;
        if (team === 0 && siteCrew(rt, site.id).free <= 0) break;
        rt.stepLegacyA2(id, -site.id, { x: site.x, y: site.y, run: false });
        assigned.add(id);
        break; // assign 1 new builder per site per scan
      }
    }

    // 4. Auto-assign unstaffed economy/support buildings (Kitchen, Armoury, Sanctuary).
    for (const kind of STAFFED_BUILDING_PRIORITY) {
      const bld = this.findUnstaffedBuilding(rt, team, kind, tick);
      if (!bld) continue;
      const pick = this.pickNearestIdle(rt, idleIds, assigned, bld.x, bld.y);
      if (pick > 0) {
        rt.stepLegacyA2(pick, -bld.id, { x: bld.x, y: bld.y, run: false });
        this.buildingAssignUntil.set(bld.id, tick + JOB_ASSIGN_COOLDOWN_TICKS);
        assigned.add(pick);
      }
    }

    // 5. Optionally train 1 idle villager in Gym / Range / Pia Center when tribe has spare adults.
    if (livingAdults >= 6 && idleIds.length - assigned.size >= 2) {
      const trainBld = this.findTrainingBuilding(rt, team, tick);
      if (trainBld) {
        const pick = this.pickNearestIdle(rt, idleIds, assigned, trainBld.x, trainBld.y);
        if (pick > 0) {
          rt.stepLegacyA2(pick, -trainBld.id, { x: trainBld.x, y: trainBld.y, run: false });
          this.buildingAssignUntil.set(trainBld.id, tick + JOB_ASSIGN_COOLDOWN_TICKS);
          assigned.add(pick);
        }
      }
    }

    // 6. Assign remaining idle villagers to gather balanced resources.
    const stock = rt.mainArrays.aShort[team];
    const food = (stock?.[0] ?? 0) + (stock?.[1] ?? 0);
    const wood = stock?.[2] ?? 0;
    const stone = stock?.[3] ?? 0;
    const bone = stock?.[4] ?? 0;

    for (const id of idleIds) {
      if (assigned.has(id)) continue;
      const ux = e[UNIT_X + id] ?? 0;
      const uy = e[UNIT_Y + id] ?? 0;

      const preferred: "food" | "wood" | "stone" | "bone" =
        food < 20 ? "food"
          : (id % 4 === 0) ? "food"
          : wood <= stone && wood <= bone ? "wood"
          : stone <= bone ? "stone"
          : "bone";

      const target =
        this.findNearestResource(rt, ux, uy, preferred) ??
        this.findNearestResource(rt, ux, uy, "wood") ??
        this.findNearestResource(rt, ux, uy, "stone") ??
        this.findNearestResource(rt, ux, uy, "food");

      if (target) {
        rt.stepLegacyA2(id, target.cell, { x: target.x, y: target.y, run: false });
      }
    }
  }

  /** Decide what building this team needs next and place its construction site near the camp. */
  private tryExpand(rt: LegacyRuntimeState, team: 0 | 1, tick: number): void {
    if (tick - this.lastBuildTick[team] < BUILD_COOLDOWN_TICKS) return;
    if (this.findOpenSites(rt, team).length > 0) return;

    const bldStart = team === 0 ? 1 : 31;
    const bldEnd = team === 0 ? 30 : 60;
    const e = rt.denseState;

    const counts = new Map<number, number>();
    let anchorX = 0;
    let anchorY = 0;
    let totalBuildings = 0;
    for (let id = bldStart; id <= bldEnd; id += 1) {
      const kind = e[BLD_KIND + id] ?? 0;
      if (kind <= 0) continue;
      totalBuildings += 1;
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
      // Anchor expansion around Chief's hut (3) or Store (6).
      if (kind === 3 || (kind === 6 && anchorX === 0 && anchorY === 0)) {
        anchorX = e[BLD_X + id] ?? 0;
        anchorY = e[BLD_Y + id] ?? 0;
      }
    }
    if (anchorX === 0 && anchorY === 0) return;
    if (totalBuildings >= 18) return; // keep base tidy and leave room for villagers

    const row = rt.mainArrays.aShort[team];
    const pop = row?.[11] ?? 0;
    const housing = row?.[16] ?? 0;
    const count = (k: number) => counts.get(k) ?? 0;

    // Choose next desired building kind in practical RTS progression order.
    let desired = -1;
    if (count(6) === 0) desired = 6; // Store
    else if (pop >= housing - 2 && count(2) < 6) desired = 2; // Hut (housing)
    else if (count(4) === 0) desired = 4; // Kitchen
    else if (count(0) === 0) desired = 0; // Armoury
    else if (count(1) === 0) desired = 1; // Gym
    else if (count(5) === 0) desired = 5; // Range
    else if (count(8) === 0) desired = 8; // Sanctuary
    else if (count(10) === 0) desired = 10; // Nursery
    else if (count(9) === 0) desired = 9; // Pia center
    else if (count(7) === 0) desired = 7; // Disco
    else if (count(11) < 2) desired = 11; // Tower (up to 2)
    else if (count(2) < 8) desired = 2; // Extra Hut

    if (desired < 0) return;

    // Check real wood / stone / bone cost against current stock.
    const [costWood = 0, costStone = 0, costBone = 0] = price(rt, desired);
    const wood = row?.[2] ?? 0;
    const stone = row?.[3] ?? 0;
    const bone = row?.[4] ?? 0;
    if (wood < costWood || stone < costStone || bone < costBone) return;

    const spot = this.findBuildSpot(rt, desired, anchorX, anchorY);
    if (!spot) return;

    const placed = rt.placeEntity(rt.gridC, team, desired, spot.x, spot.y, 1, false, -1, rt.buildingPlacementOptions());
    if (placed > 0) {
      this.lastBuildTick[team] = tick;
    }
  }

  private findBuildSpot(rt: LegacyRuntimeState, kind: number, ax: number, ay: number): { x: number; y: number } | null {
    const w = rt.game.mapWidth;
    const h = rt.game.mapHeight;
    for (let r = 4; r <= 14; r += 2) {
      for (let dy = -r; dy <= r; dy += 2) {
        for (let dx = -r; dx <= r; dx += 2) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const x = ax + dx;
          const y = ay + dy;
          if (x < 2 || y < 2 || x >= w - 3 || y >= h - 3) continue;
          if (rt.canPlaceFootprint(rt.gridC, x, y, kind, true)) {
            return { x, y };
          }
        }
      }
    }
    return null;
  }

  private findUnstaffedBuilding(
    rt: LegacyRuntimeState,
    team: 0 | 1,
    kind: number,
    tick: number,
  ): { id: number; x: number; y: number } | null {
    const start = team === 0 ? 1 : 31;
    const end = team === 0 ? 30 : 60;
    const e = rt.denseState;
    for (let id = start; id <= end; id += 1) {
      if ((e[BLD_KIND + id] ?? 0) !== kind) continue;
      if ((e[BLD_WORK + id] ?? 0) !== 0) continue; // currently upgrading/repairing
      if ((e[BLD_OWNER + id] ?? 0) > 0) continue; // already staffed
      const waitUntil = this.buildingAssignUntil.get(id) ?? 0;
      if (tick < waitUntil) continue;
      return { id, x: e[BLD_X + id] ?? 0, y: e[BLD_Y + id] ?? 0 };
    }
    return null;
  }

  private findTrainingBuilding(
    rt: LegacyRuntimeState,
    team: 0 | 1,
    tick: number,
  ): { id: number; x: number; y: number } | null {
    const start = team === 0 ? 1 : 31;
    const end = team === 0 ? 30 : 60;
    const e = rt.denseState;
    for (const kind of TRAINING_BUILDINGS) {
      for (let id = start; id <= end; id += 1) {
        if ((e[BLD_KIND + id] ?? 0) !== kind) continue;
        if ((e[BLD_WORK + id] ?? 0) !== 0) continue;
        if ((e[BLD_WORKERS + id] ?? 0) >= 1) continue;
        const waitUntil = this.buildingAssignUntil.get(id) ?? 0;
        if (tick < waitUntil) continue;
        return { id, x: e[BLD_X + id] ?? 0, y: e[BLD_Y + id] ?? 0 };
      }
    }
    return null;
  }

  private pickNearestIdle(
    rt: LegacyRuntimeState,
    idleIds: readonly number[],
    assigned: ReadonlySet<number>,
    tx: number,
    ty: number,
  ): number {
    const e = rt.denseState;
    let bestId = 0;
    let bestDist = Infinity;
    for (const id of idleIds) {
      if (assigned.has(id)) continue;
      const dx = (e[UNIT_X + id] ?? 0) - tx;
      const dy = (e[UNIT_Y + id] ?? 0) - ty;
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) {
        bestDist = dist;
        bestId = id;
      }
    }
    return bestId;
  }

  private isAutoCandidate(rt: LegacyRuntimeState, id: number, tick: number): boolean {
    const hold = this.manualHoldUntil.get(id);
    if (hold !== undefined) {
      if (tick < hold) return false;
      this.manualHoldUntil.delete(id);
    }
    const e = rt.denseState;
    if ((e[UNIT_HP + id] ?? 0) <= 0) return false;
    if ((e[UNIT_AGE + id] ?? 0) < 12) return false;
    if ((e[UNIT_HAPPINESS + id] ?? 0) < 10) return false;
    const ux = e[UNIT_X + id] ?? -1;
    const uy = e[UNIT_Y + id] ?? -1;
    if (rt.gridC[uy]?.[ux] !== id) return false;
    const type = e[UNIT_TYPE + id] ?? 0;
    if (type === 109 || type === 110 || type === 111) return false;
    return (
      (type === 69 || (type === 84 && e[UNIT_SAVED_TYPE + id] === 69)) &&
      e[UNIT_JOB_TYPE + id] === 69 &&
      e[UNIT_ORDER + id] === 0 &&
      (e[UNIT_SLOT + id] ?? -1) < 0 &&
      e[UNIT_HELD_ITEM + id] === 9 &&
      !e[UNIT_CARRY_AMOUNT + id] &&
      !((e[UNIT_FLAGS + id] ?? 0) & 96)
    );
  }

  private findOpenSites(rt: LegacyRuntimeState, team: 0 | 1): { id: number; x: number; y: number }[] {
    const e = rt.denseState;
    const start = team === 0 ? 1 : 31;
    const end = team === 0 ? 30 : 60;
    const sites: { id: number; x: number; y: number }[] = [];
    for (let id = start; id <= end; id += 1) {
      if ((e[BLD_KIND + id] ?? 0) < 12) continue;
      sites.push({ id, x: e[BLD_X + id] ?? 0, y: e[BLD_Y + id] ?? 0 });
    }
    return sites;
  }

  private findNearestResource(
    rt: LegacyRuntimeState,
    ux: number,
    uy: number,
    kind: "food" | "wood" | "stone" | "bone",
  ): { x: number; y: number; cell: number } | null {
    const w = rt.game.mapWidth;
    const h = rt.game.mapHeight;
    const e = rt.denseState;
    const minX = Math.max(1, ux - SEARCH_RADIUS);
    const maxX = Math.min(w - 2, ux + SEARCH_RADIUS);
    const minY = Math.max(1, uy - SEARCH_RADIUS);
    const maxY = Math.min(h - 2, uy + SEARCH_RADIUS);

    let best: { x: number; y: number; cell: number; dist: number } | null = null;
    for (let y = minY; y <= maxY; y += 1) {
      const row = rt.gridC[y];
      if (!row) continue;
      for (let x = minX; x <= maxX; x += 1) {
        const cell = row[x] ?? 0;
        let match = false;
        if (kind === "wood" && cell === -124) match = true;
        else if (kind === "stone" && cell === -125) match = true;
        else if (kind === "food" && cell <= -61 && cell >= -110) {
          const rk = e[RES_KIND - (cell + 61)] ?? 0;
          if (rk >= 1 && rk <= 5) match = true; // berries, mushrooms, fish
        } else if (kind === "bone" && cell <= -61 && cell >= -110) {
          const rk = e[RES_KIND - (cell + 61)] ?? 0;
          if (rk === 4 || rk === 6 || rk === 7) match = true; // bone / remains
        }
        if (!match) continue;
        const dist = (x - ux) ** 2 + (y - uy) ** 2;
        if (!best || dist < best.dist) best = { x, y, cell, dist };
      }
    }
    return best ? { x: best.x, y: best.y, cell: best.cell } : null;
  }
}

export const autoAi = new AutoAiController();
