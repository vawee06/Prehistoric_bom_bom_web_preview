import type { LegacyRuntimeState } from "../../core/LegacyRuntimeState";
import {
  BLD_KIND,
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
import { siteCrew } from "../../ui/WorkOrders";

const PLAYER_KEY = "pt.autoAi.player";
const ENEMY_KEY = "pt.autoAi.enemy";
/** Ticks between AI scans (~2s at 8 ticks/s). */
const SCAN_INTERVAL = 16;
/** After a manual player command, keep Auto-AI off that unit for at least ~15s if it becomes idle. */
const MANUAL_HOLD_TICKS = 120;
/** Max radius to search for resources or enemies around the villager. */
const SEARCH_RADIUS = 28;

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
  private readonly manualHoldUntil = new Map<number, number>();

  get player(): boolean { return this.playerEnabled; }
  get enemy(): boolean { return this.enemyEnabled; }

  setPlayer(enabled: boolean): void {
    this.playerEnabled = enabled;
    writeBool(PLAYER_KEY, enabled);
    if (!enabled) return;
    // Allow an immediate first pass when toggled on.
    this.lastScanTick = -999;
  }

  setEnemy(enabled: boolean): void {
    this.enemyEnabled = enabled;
    writeBool(ENEMY_KEY, enabled);
    if (!enabled) return;
    this.lastScanTick = -999;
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
    this.lastScanTick = -999;
  }

  /** Called once per gameplay tick from main.ts when loopMode === 1. */
  step(rt: LegacyRuntimeState): void {
    if (!this.playerEnabled && !this.enemyEnabled) return;
    if (rt.game.loopMode !== 1 || !rt.activeMap) return;
    const tick = rt.game.missionFrame ?? 0;
    if (tick - this.lastScanTick < SCAN_INTERVAL) return;
    this.lastScanTick = tick;

    if (this.playerEnabled) this.assignTeam(rt, 0, tick);
    if (this.enemyEnabled) this.assignTeam(rt, 1, tick);
  }

  private assignTeam(rt: LegacyRuntimeState, team: 0 | 1, tick: number): void {
    const startId = team === 0 ? 1 : 51;
    const endId = team === 0 ? 50 : 100;
    const e = rt.denseState;

    // Decide what resource kind this team needs most right now.
    const stock = rt.mainArrays.aShort[team];
    const food = (stock?.[0] ?? 0) + (stock?.[1] ?? 0);
    const wood = stock?.[2] ?? 0;
    const stone = stock?.[3] ?? 0;
    const bone = stock?.[4] ?? 0;

    for (let id = startId; id <= endId; id += 1) {
      if (!this.isAutoCandidate(rt, id, tick)) continue;

      const ux = e[UNIT_X + id] ?? 0;
      const uy = e[UNIT_Y + id] ?? 0;

      // 1. Help finish an incomplete construction site for our team.
      const site = this.findOpenSite(rt, team, ux, uy);
      if (site) {
        rt.stepLegacyA2(id, -site.id, { x: site.x, y: site.y, run: false });
        continue;
      }

      // 2. Gather resources balanced by current stock and spread across villagers.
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
    // Only pick truly idle, empty-handed, non-ordered villagers so we never interrupt active work.
    const isIdle =
      (type === 69 || (type === 84 && e[UNIT_SAVED_TYPE + id] === 69)) &&
      e[UNIT_JOB_TYPE + id] === 69 &&
      e[UNIT_ORDER + id] === 0 &&
      (e[UNIT_SLOT + id] ?? -1) < 0 &&
      e[UNIT_HELD_ITEM + id] === 9 &&
      !e[UNIT_CARRY_AMOUNT + id] &&
      !((e[UNIT_FLAGS + id] ?? 0) & 96);
    return isIdle;
  }

  private findOpenSite(rt: LegacyRuntimeState, team: 0 | 1, ux: number, uy: number): { id: number; x: number; y: number } | null {
    const e = rt.denseState;
    const start = team === 0 ? 1 : 31;
    const end = team === 0 ? 30 : 60;
    let best: { id: number; x: number; y: number; dist: number } | null = null;
    for (let id = start; id <= end; id += 1) {
      if ((e[BLD_KIND + id] ?? 0) < 12) continue;
      if (team === 0 && siteCrew(rt, id).free <= 0) continue;
      const bx = e[BLD_X + id] ?? 0;
      const by = e[BLD_Y + id] ?? 0;
      const dist = (bx - ux) ** 2 + (by - uy) ** 2;
      if (!best || dist < best.dist) best = { id, x: bx, y: by, dist };
    }
    return best ? { id: best.id, x: best.x, y: best.y } : null;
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
