/**
 * Villager job assignment helper & DJ morale-boost controller.
 * Allows assigning any villager to Idle, Builder, Gatherer, Chef, Smith, Healer, DJ, Warrior, or Scout
 * directly from the Villager Roster modal.
 */

import type { LegacyRuntimeState } from "../../core/LegacyRuntimeState";
import {
  BLD_HP,
  BLD_KIND,
  BLD_MAX_HP,
  BLD_PLANNED_KIND,
  BLD_WORK,
  BLD_X,
  BLD_Y,
  UNIT_AGE,
  UNIT_ENERGY,
  UNIT_HAPPINESS,
  UNIT_HELD_ITEM,
  UNIT_HP,
  UNIT_JOB_TYPE,
  UNIT_MELEE_SKILL,
  UNIT_ORDER,
  UNIT_RANGED_SKILL,
  UNIT_TYPE,
  UNIT_X,
  UNIT_Y,
} from "../../core/DenseLayout";

export type VillagerJobId =
  | "idle"
  | "builder"
  | "gatherer"
  | "chef"
  | "smith"
  | "healer"
  | "dj"
  | "warrior"
  | "scout";

export const JOB_DEFS: readonly { id: VillagerJobId; label: string; emoji: string }[] = [
  { id: "idle", label: "Idle", emoji: "💤" },
  { id: "builder", label: "Builder", emoji: "🔨" },
  { id: "gatherer", label: "Gatherer", emoji: "🌾" },
  { id: "chef", label: "Chef", emoji: "🍳" },
  { id: "smith", label: "Smith", emoji: "⚒" },
  { id: "healer", label: "Healer", emoji: "🩺" },
  { id: "dj", label: "DJ", emoji: "🎧" },
  { id: "warrior", label: "Warrior", emoji: "⚔" },
  { id: "scout", label: "Scout", emoji: "🧭" },
];

class VillagerJobsController {
  private readonly customRoles = new Map<number, VillagerJobId>();
  private lastDjTick = -999;

  reset(): void {
    this.customRoles.clear();
    this.lastDjTick = -999;
  }

  getAssignedRole(id: number): VillagerJobId | null {
    return this.customRoles.get(id) ?? null;
  }

  detectJob(rt: LegacyRuntimeState, id: number): VillagerJobId {
    const custom = this.customRoles.get(id);
    if (custom) return custom;
    const e = rt.denseState;
    const job = e[UNIT_JOB_TYPE + id] ?? 69;
    const type = e[UNIT_TYPE + id] ?? 69;
    if (job === 56 || type === 77) return "builder";
    if (job >= 10 && job <= 30) return "gatherer";
    if (type === 45 || job === 45) return "chef";
    if (type === 46 || job === 46) return "smith";
    if (type === 47 || job === 47) return "healer";
    return "idle";
  }

  private findBuilding(
    rt: LegacyRuntimeState,
    team: 0 | 1,
    matcher: (kind: number, planned: number, work: number) => boolean,
    fromX: number,
    fromY: number,
  ): { id: number; x: number; y: number } | null {
    const start = team === 0 ? 1 : 31;
    const end = team === 0 ? 30 : 60;
    const e = rt.denseState;
    let best: { id: number; x: number; y: number } | null = null;
    let bestDist = Infinity;
    for (let id = start; id <= end; id += 1) {
      if ((e[BLD_HP + id] ?? 0) <= 0 && (e[BLD_MAX_HP + id] ?? 0) <= 0) continue;
      const kind = e[BLD_KIND + id] ?? -1;
      const planned = e[BLD_PLANNED_KIND + id] ?? -1;
      const work = e[BLD_WORK + id] ?? 0;
      if (!matcher(kind, planned, work)) continue;
      const bx = e[BLD_X + id] ?? 0;
      const by = e[BLD_Y + id] ?? 0;
      const d = (bx - fromX) ** 2 + (by - fromY) ** 2;
      if (d < bestDist) {
        bestDist = d;
        best = { id, x: bx, y: by };
      }
    }
    return best;
  }

  assignJob(rt: LegacyRuntimeState, id: number, role: VillagerJobId): string {
    const e = rt.denseState;
    if ((e[UNIT_HP + id] ?? 0) <= 0) return "Villager is not alive.";
    const team: 0 | 1 = id <= 50 ? 0 : 1;
    const ux = e[UNIT_X + id] ?? 0;
    const uy = e[UNIT_Y + id] ?? 0;

    this.customRoles.set(id, role);

    switch (role) {
      case "idle":
        e[UNIT_JOB_TYPE + id] = 69;
        e[UNIT_TYPE + id] = 69;
        e[UNIT_ORDER + id] = 0;
        return "Set to Idle.";
      case "builder": {
        e[UNIT_JOB_TYPE + id] = 56;
        const site = this.findBuilding(rt, team, (k) => k >= 12, ux, uy);
        if (site) {
          rt.stepLegacyA2(id, -site.id, { x: site.x, y: site.y, run: true });
          return "Assigned as Builder (heading to site).";
        }
        return "Assigned as Builder (no active site yet).";
      }
      case "gatherer": {
        e[UNIT_JOB_TYPE + id] = 10;
        // Find nearest resource tile within radius 12
        const h = rt.gridC.length;
        const w = rt.gridC[0]?.length ?? 0;
        let bestX = -1;
        let bestY = -1;
        let bestCell = 0;
        let bestDist = Infinity;
        for (let dy = -12; dy <= 12; dy += 1) {
          const y = uy + dy;
          if (y < 0 || y >= h) continue;
          for (let dx = -12; dx <= 12; dx += 1) {
            const x = ux + dx;
            if (x < 0 || x >= w) continue;
            const cell = rt.gridC[y]?.[x] ?? 0;
            // Resource tiles are negative values outside building IDs (-1..-60)
            if (cell < -60) {
              const d = dx * dx + dy * dy;
              if (d < bestDist) {
                bestDist = d;
                bestX = x;
                bestY = y;
                bestCell = cell;
              }
            }
          }
        }
        if (bestX >= 0) {
          rt.stepLegacyA2(id, bestCell, { x: bestX, y: bestY, run: false });
          return "Assigned as Gatherer (heading to resource).";
        }
        return "Assigned as Gatherer.";
      }
      case "chef": {
        const kitchen = this.findBuilding(rt, team, (k, _p, w) => k === 4 && w === 0, ux, uy);
        if (kitchen) {
          rt.stepLegacyA2(id, -kitchen.id, { x: kitchen.x, y: kitchen.y, run: true });
          return "Assigned as Chef (heading to Kitchen).";
        }
        return "Assigned as Chef (build a Kitchen first).";
      }
      case "smith": {
        // Note: finished Armoury has BLD_KIND === 0 (not <= 0)
        const armoury = this.findBuilding(rt, team, (k, p, w) => (k === 0 || p === 0) && w === 0, ux, uy);
        if (armoury) {
          rt.stepLegacyA2(id, -armoury.id, { x: armoury.x, y: armoury.y, run: true });
          return "Assigned as Smith (heading to Armoury).";
        }
        return "Assigned as Smith (build an Armoury first).";
      }
      case "healer": {
        const sanc = this.findBuilding(rt, team, (k, _p, w) => k === 5 && w === 0, ux, uy);
        if (sanc) {
          rt.stepLegacyA2(id, -sanc.id, { x: sanc.x, y: sanc.y, run: true });
          return "Assigned as Healer (heading to Sanctuary).";
        }
        return "Assigned as Healer (build a Sanctuary first).";
      }
      case "dj": {
        e[UNIT_JOB_TYPE + id] = 69;
        e[UNIT_HAPPINESS + id] = Math.min(100, (e[UNIT_HAPPINESS + id] ?? 50) + 10);
        return "Assigned as DJ! Boosts nearby villagers' happiness & energy.";
      }
      case "warrior": {
        if ((e[UNIT_HELD_ITEM + id] ?? 9) === 9) {
          e[UNIT_HELD_ITEM + id] = (e[UNIT_RANGED_SKILL + id] ?? 0) > (e[UNIT_MELEE_SKILL + id] ?? 0) ? 1 : 0;
        }
        return "Assigned as Warrior.";
      }
      case "scout": {
        e[UNIT_JOB_TYPE + id] = 69;
        return "Assigned as Scout.";
      }
    }
  }

  /** Periodic DJ morale aura tick (called from main.ts). */
  step(rt: LegacyRuntimeState): void {
    if (rt.game.loopMode !== 1 || !rt.activeMap) return;
    const tick = rt.game.missionFrame ?? 0;
    if (tick - this.lastDjTick < 40) return;
    this.lastDjTick = tick;

    const e = rt.denseState;
    for (const [djId, role] of this.customRoles) {
      if (role !== "dj") continue;
      if ((e[UNIT_HP + djId] ?? 0) <= 0 || (e[UNIT_AGE + djId] ?? 0) < 12) {
        this.customRoles.delete(djId);
        continue;
      }
      const dx = e[UNIT_X + djId] ?? 0;
      const dy = e[UNIT_Y + djId] ?? 0;
      const teamStart = djId <= 50 ? 1 : 51;
      const teamEnd = djId <= 50 ? 50 : 100;
      for (let v = teamStart; v <= teamEnd; v += 1) {
        if ((e[UNIT_HP + v] ?? 0) <= 0) continue;
        const vx = e[UNIT_X + v] ?? 0;
        const vy = e[UNIT_Y + v] ?? 0;
        if ((vx - dx) ** 2 + (vy - dy) ** 2 <= 36) {
          e[UNIT_HAPPINESS + v] = Math.min(100, (e[UNIT_HAPPINESS + v] ?? 50) + 2);
          e[UNIT_ENERGY + v] = Math.min(100, (e[UNIT_ENERGY + v] ?? 50) + 1);
        }
      }
    }
  }
}

export const villagerJobs = new VillagerJobsController();
