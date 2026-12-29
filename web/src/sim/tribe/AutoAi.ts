import type { LegacyRuntimeState } from "../../core/LegacyRuntimeState";
import {
  BLD_HP,
  BLD_KIND,
  BLD_MAX_HP,
  BLD_OWNER,
  BLD_PLANNED_KIND,
  BLD_WORK,
  BLD_WORKERS,
  BLD_X,
  BLD_Y,
  RES_KIND,
  UNIT_AGE,
  UNIT_BUILD_SKILL,
  UNIT_CARRY_AMOUNT,
  UNIT_FLAGS,
  UNIT_GATHER_SKILL,
  UNIT_HAPPINESS,
  UNIT_HELD_ITEM,
  UNIT_HP,
  UNIT_JOB_TYPE,
  UNIT_MAX_HP,
  UNIT_MELEE_SKILL,
  UNIT_ORDER,
  UNIT_RANGED_SKILL,
  UNIT_SAVED_TYPE,
  UNIT_SLOT,
  UNIT_SORCERY_SKILL,
  UNIT_TYPE,
  UNIT_X,
  UNIT_Y,
} from "../../core/DenseLayout";
import { price } from "../../ui/BuildingStatus";
import { orderStorePickup } from "../../ui/LegacyZAg";
import { siteCrew } from "../../ui/WorkOrders";

const PLAYER_KEY = "pt.autoAi.player";
const ENEMY_KEY = "pt.autoAi.enemy";
/** Ticks between AI scans (~2s at 8 ticks/s). */
const SCAN_INTERVAL = 16;
/** After a manual player command, keep Auto-AI off that unit for at least ~15s if it becomes idle. */
const MANUAL_HOLD_TICKS = 120;
/** Wait between placing new expansion buildings (~8s). */
const BUILD_COOLDOWN_TICKS = 64;
/** Avoid sending multiple workers to the same building while the first walks over (~6s). */
const JOB_ASSIGN_COOLDOWN_TICKS = 48;
/** Max radius to search for resources around a villager. */
const SEARCH_RADIUS = 28;
/** Max trainees allowed inside each Gym / Range at once. */
const MAX_TRAINEES_PER_BUILDING = 2;

/** Staffed economy/support buildings that need a dedicated owner/worker inside. */
const STAFFED_BUILDING_PRIORITY = [4, 0, 8] as const; // Kitchen, Armoury, Sanctuary
/** Weapon codes ranked from best to weakest: Tomahawk, Bone Mace, Stone Axe, Spear, Stone, Club. */
const WEAPON_RANK = [5, 4, 3, 2, 1, 0] as const;

/** Approximate weapon tier score for comparing held items (`9` = bare hands). */
function heldWeaponTier(heldItem: number): number {
  if (heldItem === 9 || heldItem < 0) return -1;
  // Held item indices map to weapon codes (5=Tomahawk best .. 0=Club lowest; higher = better).
  if (heldItem >= 0 && heldItem <= 5) return heldItem;
  return 0;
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
    if (rt.multiplayerActive) return;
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

    // 2. Collect living adults, idle adults, gatherers, and building owners.
    const startId = team === 0 ? 1 : 51;
    const endId = team === 0 ? 50 : 100;
    const bldStart = team === 0 ? 1 : 31;
    const bldEnd = team === 0 ? 30 : 60;
    const e = rt.denseState;

    const owners = new Set<number>();
    for (let b = bldStart; b <= bldEnd; b += 1) {
      if (!this.buildingExists(rt, b)) continue;
      const o = e[BLD_OWNER + b] ?? 0;
      if (o > 0) owners.add(o);
    }

    const idleIds: number[] = [];
    const gathererIds: number[] = [];
    const allAdults: number[] = [];
    let armedCount = 0;

    for (let id = startId; id <= endId; id += 1) {
      if ((e[UNIT_HP + id] ?? 0) <= 0 || (e[UNIT_AGE + id] ?? 0) < 12) continue;
      allAdults.push(id);
      if ((e[UNIT_HELD_ITEM + id] ?? 9) !== 9) armedCount += 1;
      if (this.isHeldByPlayer(id, tick)) continue;
      if (this.isOnMapAndAvailable(rt, id)) {
        if (this.isTrulyIdle(rt, id)) idleIds.push(id);
        else if (!owners.has(id) && this.isGatherer(rt, id)) gathererIds.push(id);
      }
    }

    // 3. Auto-queue weapons in finished Armouries based on total adult villagers.
    this.autoQueueWeapons(rt, team, allAdults.length, armedCount);

    const assigned = new Set<number>();

    // 4. Assign idle villagers to open construction sites first.
    const openSites = this.findOpenSites(rt, team);
    for (const site of openSites) {
      for (const id of idleIds) {
        if (assigned.has(id)) continue;
        if (team === 0 && siteCrew(rt, site.id).free <= 0) break;
        rt.stepLegacyA2(id, -site.id, { x: site.x, y: site.y, run: false });
        assigned.add(id);
        break;
      }
    }

    // 5. Staff vacant economy/support buildings (Kitchen, Armoury, Sanctuary) by relevant skill.
    //    Can pull an idle adult OR a gathering villager if no idle adult is available.
    const staffPool = [...idleIds, ...gathererIds];
    for (const kind of STAFFED_BUILDING_PRIORITY) {
      const bld = this.findUnstaffedBuilding(rt, team, kind, tick);
      if (!bld) continue;
      const pick = this.pickBestForBuilding(rt, staffPool, idleIds, assigned, kind, bld.x, bld.y);
      if (pick > 0) {
        rt.stepLegacyA2(pick, -bld.id, { x: bld.x, y: bld.y, run: false });
        this.buildingAssignUntil.set(bld.id, tick + JOB_ASSIGN_COOLDOWN_TICKS);
        assigned.add(pick);
      }
    }

    // 6. Auto-equip the best available weapon from the Store (up to 2 villagers per scan).
    this.autoEquipBestWeapons(rt, team, [...idleIds, ...gathererIds], assigned);

    // 7. Rotate 1-2 villagers at a time through Gym (kind 1) and Range (kind 5) until stats/HP are maxed.
    this.assignTraining(rt, team, idleIds, gathererIds, allAdults.length, assigned, tick);

    // 8. Assign remaining idle villagers to gather balanced resources.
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

  /** Check whether a building slot actually contains a living building or construction site.
   *  NOTE: Finished Armoury has BLD_KIND === 0, so NEVER test `kind <= 0`! */
  private buildingExists(rt: LegacyRuntimeState, id: number): boolean {
    const e = rt.denseState;
    return (e[BLD_HP + id] ?? 0) > 0 || (e[BLD_MAX_HP + id] ?? 0) > 0;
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
      if (!this.buildingExists(rt, id)) continue;
      const rawKind = e[BLD_KIND + id] ?? -1;
      // Construction sites (kind >= 12) count toward their planned finished kind so we don't double-build.
      const logicalKind = rawKind >= 12 ? (e[BLD_PLANNED_KIND + id] ?? rawKind - 12) : rawKind;
      if (logicalKind < 0 || logicalKind > 11) continue;
      totalBuildings += 1;
      counts.set(logicalKind, (counts.get(logicalKind) ?? 0) + 1);
      // Anchor expansion around Chief's hut (3) or Store (6).
      if (logicalKind === 3 || (logicalKind === 6 && anchorX === 0 && anchorY === 0)) {
        anchorX = e[BLD_X + id] ?? 0;
        anchorY = e[BLD_Y + id] ?? 0;
      }
    }
    if (anchorX === 0 && anchorY === 0) return;
    if (totalBuildings >= 18) return;

    const row = rt.mainArrays.aShort[team];
    const pop = row?.[11] ?? 0;
    const housing = row?.[16] ?? 0;
    const count = (k: number) => counts.get(k) ?? 0;

    // Practical RTS expansion order (never duplicates unique buildings like Armoury/Kitchen/etc.).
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

  /** Auto-queue weapons inside finished Armouries based on total adult villagers. */
  private autoQueueWeapons(rt: LegacyRuntimeState, team: 0 | 1, adultCount: number, armedCount: number): void {
    const queueRows = rt.mainArrays.aByte3[team];
    const stock = rt.mainArrays.aShort[team];
    if (!queueRows || !stock) return;

    const bldStart = team === 0 ? 1 : 31;
    const bldEnd = team === 0 ? 30 : 60;
    const e = rt.denseState;

    // Count weapons currently in the Store.
    let storeWeapons = 0;
    for (let code = 0; code <= 5; code += 1) {
      const cnt = stock[5 + code] ?? 0;
      storeWeapons += code === 1 ? Math.floor(cnt / 5) : cnt;
    }

    const needed = Math.max(0, adultCount - armedCount - storeWeapons);
    if (needed <= 0) return;

    for (let id = bldStart; id <= bldEnd; id += 1) {
      if (!this.buildingExists(rt, id)) continue;
      if ((e[BLD_KIND + id] ?? -1) !== 0) continue; // Armoury only

      const orders = queueRows.find(row => row && row[11] === id);
      if (!orders) continue;

      let queued = 0;
      for (let code = 0; code <= 5; code += 1) queued += Math.max(0, orders[code] ?? 0);
      if (queued >= needed) continue;

      // Queue the strongest weapons first up to the 9-per-slot limit.
      const toAdd = Math.min(needed - queued, 3);
      let added = 0;
      for (const code of WEAPON_RANK) {
        if (code === 1) continue; // focus on reusable melee/ranged weapons first
        const cur = orders[code] ?? 0;
        if (cur >= 9) continue;
        orders[code] = cur + 1;
        added += 1;
        if (added >= toAdd) break;
      }
    }
  }

  /** Send unarmed or weakly armed villagers to pick up the best weapon currently in the Store. */
  private autoEquipBestWeapons(
    rt: LegacyRuntimeState,
    team: 0 | 1,
    candidates: readonly number[],
    assigned: Set<number>,
  ): void {
    const stock = rt.mainArrays.aShort[team];
    if (!stock) return;
    const store = this.findStore(rt, team);
    if (!store) return;

    const e = rt.denseState;
    let issued = 0;
    for (const id of candidates) {
      if (issued >= 2) break;
      if (assigned.has(id)) continue;
      if ((e[UNIT_CARRY_AMOUNT + id] ?? 0) > 0) continue;
      const type = e[UNIT_TYPE + id] ?? 0;
      if (type >= 44 && type <= 50) continue; // already heading to Store

      const currentTier = heldWeaponTier(e[UNIT_HELD_ITEM + id] ?? 9);
      let bestCode = -1;
      for (const code of WEAPON_RANK) {
        const minNeeded = code === 1 ? 5 : 1;
        if ((stock[5 + code] ?? 0) >= minNeeded && code > currentTier) {
          bestCode = code;
          break;
        }
      }
      if (bestCode < 0) continue;

      orderStorePickup(e, id, store.x, store.y, bestCode, true);
      assigned.add(id);
      issued += 1;
    }
  }

  /** Send 1-2 villagers at a time to Gym (1) or Range (5) until their HP/stats reach max. */
  private assignTraining(
    rt: LegacyRuntimeState,
    team: 0 | 1,
    idleIds: readonly number[],
    gathererIds: readonly number[],
    adultCount: number,
    assigned: Set<number>,
    tick: number,
  ): void {
    const bldStart = team === 0 ? 1 : 31;
    const bldEnd = team === 0 ? 30 : 60;
    const e = rt.denseState;
    const pool = adultCount >= 8 ? [...idleIds, ...gathererIds] : [...idleIds];

    for (const kind of [1, 5] as const) {
      for (let bldId = bldStart; bldId <= bldEnd; bldId += 1) {
        if (!this.buildingExists(rt, bldId)) continue;
        if ((e[BLD_KIND + bldId] ?? -1) !== kind) continue;
        if ((e[BLD_WORK + bldId] ?? 0) !== 0) continue;
        if ((e[BLD_WORKERS + bldId] ?? 0) >= MAX_TRAINEES_PER_BUILDING) continue;
        const waitUntil = this.buildingAssignUntil.get(bldId) ?? 0;
        if (tick < waitUntil) continue;

        // Pick villager who still needs training (lowest relevant stat first).
        let bestId = 0;
        let bestScore = Infinity;
        for (const id of pool) {
          if (assigned.has(id)) continue;
          const maxed = kind === 1
            ? (e[UNIT_MAX_HP + id] ?? 0) >= 95 && (e[UNIT_MELEE_SKILL + id] ?? 0) >= 80
            : (e[UNIT_RANGED_SKILL + id] ?? 0) >= 80;
          if (maxed) continue;

          const stat = kind === 1
            ? (e[UNIT_MELEE_SKILL + id] ?? 0) + (e[UNIT_MAX_HP + id] ?? 0) * 0.5
            : (e[UNIT_RANGED_SKILL + id] ?? 0);
          const idleBonus = idleIds.includes(id) ? -25 : 0;
          const score = stat + idleBonus;
          if (score < bestScore) {
            bestScore = score;
            bestId = id;
          }
        }
        if (bestId > 0) {
          rt.stepLegacyA2(bestId, -bldId, { x: e[BLD_X + bldId] ?? 0, y: e[BLD_Y + bldId] ?? 0, run: false });
          this.buildingAssignUntil.set(bldId, tick + JOB_ASSIGN_COOLDOWN_TICKS);
          assigned.add(bestId);
        }
      }
    }
  }

  private findStore(rt: LegacyRuntimeState, team: 0 | 1): { id: number; x: number; y: number } | null {
    const start = team === 0 ? 1 : 31;
    const end = team === 0 ? 30 : 60;
    const e = rt.denseState;
    for (let id = start; id <= end; id += 1) {
      if (!this.buildingExists(rt, id)) continue;
      if ((e[BLD_KIND + id] ?? -1) === 6 && (e[BLD_WORK + id] ?? 0) === 0) {
        return { id, x: e[BLD_X + id] ?? 0, y: e[BLD_Y + id] ?? 0 };
      }
    }
    return null;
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
      if (!this.buildingExists(rt, id)) continue;
      if ((e[BLD_KIND + id] ?? -1) !== kind) continue;
      if ((e[BLD_WORK + id] ?? 0) !== 0) continue;
      if ((e[BLD_OWNER + id] ?? 0) > 0) continue;
      const waitUntil = this.buildingAssignUntil.get(id) ?? 0;
      if (tick < waitUntil) continue;
      return { id, x: e[BLD_X + id] ?? 0, y: e[BLD_Y + id] ?? 0 };
    }
    return null;
  }

  private pickBestForBuilding(
    rt: LegacyRuntimeState,
    pool: readonly number[],
    idleIds: readonly number[],
    assigned: ReadonlySet<number>,
    kind: number,
    tx: number,
    ty: number,
  ): number {
    const e = rt.denseState;
    let bestId = 0;
    let bestScore = -Infinity;
    for (const id of pool) {
      if (assigned.has(id)) continue;
      let skill = 0;
      if (kind === 8) skill = e[UNIT_SORCERY_SKILL + id] ?? 0; // Sanctuary -> sorcery
      else if (kind === 0) skill = (e[UNIT_BUILD_SKILL + id] ?? 0) + (e[UNIT_MELEE_SKILL + id] ?? 0) * 0.25; // Armoury
      else if (kind === 4) skill = e[UNIT_GATHER_SKILL + id] ?? 0; // Kitchen

      const idleBonus = idleIds.includes(id) ? 15 : 0;
      const dist = Math.hypot((e[UNIT_X + id] ?? 0) - tx, (e[UNIT_Y + id] ?? 0) - ty);
      const score = skill + idleBonus - dist * 0.3;
      if (score > bestScore) {
        bestScore = score;
        bestId = id;
      }
    }
    return bestId;
  }

  private isHeldByPlayer(id: number, tick: number): boolean {
    const hold = this.manualHoldUntil.get(id);
    if (hold === undefined) return false;
    if (tick < hold) return true;
    this.manualHoldUntil.delete(id);
    return false;
  }

  private isOnMapAndAvailable(rt: LegacyRuntimeState, id: number): boolean {
    const e = rt.denseState;
    if ((e[UNIT_HAPPINESS + id] ?? 0) < 10) return false;
    const ux = e[UNIT_X + id] ?? -1;
    const uy = e[UNIT_Y + id] ?? -1;
    if (rt.gridC[uy]?.[ux] !== id) return false;
    const type = e[UNIT_TYPE + id] ?? 0;
    if (type === 109 || type === 110 || type === 111) return false;
    if ((e[UNIT_FLAGS + id] ?? 0) & 96) return false; // Call to arms / Form up
    return true;
  }

  private isTrulyIdle(rt: LegacyRuntimeState, id: number): boolean {
    const e = rt.denseState;
    const type = e[UNIT_TYPE + id] ?? 0;
    return (
      (type === 69 || (type === 84 && e[UNIT_SAVED_TYPE + id] === 69)) &&
      e[UNIT_JOB_TYPE + id] === 69 &&
      e[UNIT_ORDER + id] === 0 &&
      (e[UNIT_SLOT + id] ?? -1) < 0 &&
      !e[UNIT_CARRY_AMOUNT + id]
    );
  }

  private isGatherer(rt: LegacyRuntimeState, id: number): boolean {
    const e = rt.denseState;
    const job = e[UNIT_JOB_TYPE + id] ?? 0;
    const type = e[UNIT_TYPE + id] ?? 0;
    // Resource gathering jobs/states (wood, stone, berry, bone, fish)
    const gatheringJob = job >= 10 && job <= 30;
    const gatheringType = type >= 10 && type <= 30;
    return (gatheringJob || gatheringType) && !(e[UNIT_CARRY_AMOUNT + id] ?? 0);
  }

  private findOpenSites(rt: LegacyRuntimeState, team: 0 | 1): { id: number; x: number; y: number }[] {
    const e = rt.denseState;
    const start = team === 0 ? 1 : 31;
    const end = team === 0 ? 30 : 60;
    const sites: { id: number; x: number; y: number }[] = [];
    for (let id = start; id <= end; id += 1) {
      if (!this.buildingExists(rt, id)) continue;
      if ((e[BLD_KIND + id] ?? -1) < 12) continue;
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
          if (rk >= 1 && rk <= 5) match = true;
        } else if (kind === "bone" && cell <= -61 && cell >= -110) {
          const rk = e[RES_KIND - (cell + 61)] ?? 0;
          if (rk === 4 || rk === 6 || rk === 7) match = true;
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
