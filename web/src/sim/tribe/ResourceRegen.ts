/**
 * Resource depletion & cooldown regrowth controller.
 * When any harvestable resource node (slots 0..49) depletes, it enters a cooldown
 * (~30s) during which it cannot be harvested, then regenerates back to full so
 * villagers can harvest it again.
 */

import type { LegacyRuntimeState } from "../../core/LegacyRuntimeState";
import { RES_AMOUNT, RES_KIND, RES_X, RES_Y } from "../../core/DenseLayout";

const RES_SLOTS = 50;
const REGEN_COOLDOWN_TICKS = 240; // ~30s at 8 ticks/s

export interface CoolingNode {
  slot: number;
  x: number;
  y: number;
  kind: number;
  amount: number;
  readyAtTick: number;
}

class ResourceRegenController {
  private initialized = false;
  private lastTick = -1;
  private readonly initialKind = new Int16Array(RES_SLOTS);
  private readonly initialAmount = new Int16Array(RES_SLOTS);
  private readonly cooling = new Map<number, CoolingNode>();

  reset(): void {
    this.initialized = false;
    this.lastTick = -1;
    this.initialKind.fill(0);
    this.initialAmount.fill(0);
    this.cooling.clear();
  }

  getCoolingNodes(): IterableIterator<CoolingNode> {
    return this.cooling.values();
  }

  step(rt: LegacyRuntimeState): void {
    if (rt.game.loopMode !== 1 || !rt.activeMap) return;
    const tick = rt.game.missionFrame ?? 0;
    if (tick < this.lastTick) this.reset();
    this.lastTick = tick;

    const e = rt.denseState;
    if (!this.initialized) {
      this.initialized = true;
      for (let i = 0; i < RES_SLOTS; i += 1) {
        const k = e[RES_KIND + i] ?? 0;
        const a = e[RES_AMOUNT + i] ?? 0;
        if (k > 0 && k < 6 && a > 0) {
          this.initialKind[i] = k;
          this.initialAmount[i] = a;
        }
      }
      return;
    }

    for (let i = 0; i < RES_SLOTS; i += 1) {
      const origKind = this.initialKind[i] ?? 0;
      const origAmount = this.initialAmount[i] ?? 0;
      if (origKind <= 0 || origAmount <= 0) continue;

      const curKind = e[RES_KIND + i] ?? 0;
      const curAmount = e[RES_AMOUNT + i] ?? 0;
      const x = e[RES_X + i] ?? 0;
      const y = e[RES_Y + i] ?? 0;

      const activeCooldown = this.cooling.get(i);
      if (activeCooldown) {
        if (tick >= activeCooldown.readyAtTick) {
          const row = rt.gridC[y];
          if (row && x >= 0 && x < row.length && (row[x] ?? 0) === 0) {
            e[RES_KIND + i] = origKind;
            e[RES_AMOUNT + i] = origAmount;
            row[x] = -61 - i;
            this.cooling.delete(i);
          } else {
            // Wait briefly if a unit is standing on the tile
            activeCooldown.readyAtTick = tick + 16;
          }
        }
        continue;
      }

      // Detect newly depleted node
      if (curAmount <= 0 || curKind === 0 || curKind === 7) {
        e[RES_AMOUNT + i] = 0;
        e[RES_KIND + i] = 0;
        const row = rt.gridC[y];
        if (row && x >= 0 && x < row.length && (row[x] ?? 0) === -61 - i) {
          row[x] = 0;
        }
        this.cooling.set(i, {
          slot: i,
          x,
          y,
          kind: origKind,
          amount: origAmount,
          readyAtTick: tick + REGEN_COOLDOWN_TICKS,
        });
      }
    }
  }
}

export const resourceRegen = new ResourceRegenController();
