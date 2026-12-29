/**
 * Runtime controller for custom forged weapons, on-hit status effects,
 * live combat VFX events, and weapon drop/pickup on villager death.
 *
 * Weapons forged in the pre-game Weapon Forge are NOT automatically equipped at match start;
 * players forge them at the Armoury (or pick up dropped weapons from fallen villagers).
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
  UNIT_HELD_ITEM,
  UNIT_HP,
  UNIT_MAX_HP,
  UNIT_MELEE_SKILL,
  UNIT_OFFSET_X,
  UNIT_OFFSET_Y,
  UNIT_RANGED_SKILL,
  UNIT_SCOUT_SKILL,
  UNIT_SPEED,
  UNIT_TIMER,
  UNIT_X,
  UNIT_Y,
} from "../../core/DenseLayout";
import { EFFECT_META, loadCustomWeapons, type CustomWeapon } from "../../editor/CustomWeapon";

const TICKS_PER_SEC = 8;

export interface ActiveStatus {
  stunUntil: number;
  stunX: number;
  stunY: number;
  flameUntil: number;
  flameDmg: number;
  poisonUntil: number;
  poisonDmg: number;
  frostUntil: number;
  frostSavedSpeed: number;
}

export interface DroppedWeapon {
  id: number;
  x: number;
  y: number;
  slot: "melee" | "ranged";
  heldItem: number;
  customWeapon: CustomWeapon | null;
  droppedAtTick: number;
}

export interface FxBurst {
  unitId: number;
  kind: "flame" | "stun" | "frost" | "poison" | "lifesteal" | "crit" | "pickup";
  createdAt: number;
}

export interface Projectile {
  id: number;
  fromCol: number;
  fromRow: number;
  targetId: number;
  lastTargetCol: number;
  lastTargetRow: number;
  icon: string;
  fxEmoji: string;
  fxColor: string;
  createdAt: number;
  durationMs: number;
}

const clampByte = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, Math.round(v)));

class CustomWeaponEffectsController {
  private initialized = false;
  private lastTick = -1;
  private nextDropId = 1;
  private nextProjId = 1;
  private readonly prevHp = new Int16Array(101);
  private readonly prevHeld = new Int8Array(101);
  private readonly prevX = new Int16Array(101);
  private readonly prevY = new Int16Array(101);
  private readonly unitWeapon = new Map<number, CustomWeapon>();
  private readonly statuses = new Map<number, ActiveStatus>();
  readonly droppedWeapons: DroppedWeapon[] = [];
  readonly bursts: FxBurst[] = [];
  readonly projectiles: Projectile[] = [];

  reset(): void {
    this.initialized = false;
    this.lastTick = -1;
    this.nextDropId = 1;
    this.nextProjId = 1;
    this.prevHp.fill(0);
    this.prevHeld.fill(9);
    this.prevX.fill(0);
    this.prevY.fill(0);
    this.unitWeapon.clear();
    this.statuses.clear();
    this.droppedWeapons.length = 0;
    this.bursts.length = 0;
    this.projectiles.length = 0;
  }

  getEquippedWeapon(unitId: number): CustomWeapon | null {
    return this.unitWeapon.get(unitId) ?? null;
  }

  getEquippedEntries(): IterableIterator<[number, CustomWeapon]> {
    return this.unitWeapon.entries();
  }

  getStatusEntries(): IterableIterator<[number, ActiveStatus]> {
    return this.statuses.entries();
  }

  getActiveStatuses(unitId: number, tick: number): string[] {
    const st = this.statuses.get(unitId);
    if (!st) return [];
    const out: string[] = [];
    if (tick < st.stunUntil) out.push("stun");
    if (tick < st.flameUntil) out.push("flame");
    if (tick < st.frostUntil) out.push("frost");
    if (tick < st.poisonUntil) out.push("poison");
    return out;
  }

  private pushBurst(unitId: number, kind: FxBurst["kind"]): void {
    this.bursts.push({ unitId, kind, createdAt: performance.now() });
    if (this.bursts.length > 60) this.bursts.shift();
  }

  /**
   * Direct combat hook called from UnitRuntime.entityStrikeGate's onHitLanded.
   * Fires for ALL targets (units, animals, buildings) so every ranged throw
   * spawns a visible target-tracking projectile straight to the impact point.
   */
  onStrike(rt: LegacyRuntimeState, attackerId: number, targetKind: number, targetId: number, hx: number, hy: number): void {
    if (rt.game.loopMode !== 1 || !rt.activeMap) return;
    if (attackerId <= 0 || attackerId > 100) return;
    const e = rt.denseState;
    const ax = e[UNIT_X + attackerId] ?? 0;
    const ay = e[UNIT_Y + attackerId] ?? 0;
    const fromCol = ax + (e[UNIT_OFFSET_X + attackerId] ?? 0) / 22;
    const fromRow = ay + (e[UNIT_OFFSET_Y + attackerId] ?? 0) / 16;

    const held = e[UNIT_HELD_ITEM + attackerId] ?? 9;
    const weapon = this.unitWeapon.get(attackerId) ?? null;
    const dist = Math.hypot(hx - ax, hy - ay);
    const isRanged = weapon?.slot === "ranged" || held === 1 || held === 2 || held === 5 || dist > 1.25;
    if (!isRanged) return;

    const customOn = rt.customWeaponsEnabled !== false;
    const firstFx = customOn && weapon && weapon.effects.length > 0
      ? EFFECT_META[weapon.effects[0]!.id]
      : null;

    this.projectiles.push({
      id: this.nextProjId++,
      fromCol,
      fromRow,
      // Only track live UNIT_HP coords for unit targets (targetKind === 1); animals/buildings use exact impact tile (hx, hy)
      targetId: targetKind === 1 && targetId >= 1 && targetId <= 100 ? targetId : 0,
      lastTargetCol: hx,
      lastTargetRow: hy,
      icon: held === 1 ? "🪨" : "🔱",
      fxEmoji: firstFx ? firstFx.emoji : "",
      fxColor: firstFx ? firstFx.color : "#fde047",
      createdAt: performance.now(),
      durationMs: Math.max(150, Math.min(360, dist * 55)),
    });
    if (this.projectiles.length > 48) this.projectiles.shift();
  }

  /** Equips a forged weapon onto a specific villager, applying its stat bonuses & on-hit effects immediately. */
  equipUnit(rt: LegacyRuntimeState, id: number, weapon: CustomWeapon): boolean {
    const e = rt.denseState;
    if ((e[UNIT_HP + id] ?? 0) <= 0 || (e[UNIT_AGE + id] ?? 0) < 12) return false;
    const prev = this.unitWeapon.get(id);
    if (prev && prev.id === weapon.id) {
      this.unitWeapon.set(id, weapon);
      return true;
    }
    this.unitWeapon.set(id, weapon);
    const s = weapon.stats;
    if (s.bonusHp > 0) {
      const newMax = clampByte((e[UNIT_MAX_HP + id] ?? 20) + s.bonusHp, 1, 127);
      const newHp = clampByte((e[UNIT_HP + id] ?? 20) + s.bonusHp, 1, newMax);
      e[UNIT_MAX_HP + id] = newMax;
      e[UNIT_HP + id] = newHp;
    }
    if (s.bonusMelee > 0) {
      e[UNIT_MELEE_SKILL + id] = clampByte((e[UNIT_MELEE_SKILL + id] ?? 0) + s.bonusMelee, 0, 30);
    }
    if (s.bonusRanged > 0) {
      e[UNIT_RANGED_SKILL + id] = clampByte((e[UNIT_RANGED_SKILL + id] ?? 0) + s.bonusRanged, 0, 30);
    }
    if (s.bonusScout > 0) {
      e[UNIT_SCOUT_SKILL + id] = clampByte((e[UNIT_SCOUT_SKILL + id] ?? 0) + s.bonusScout, 0, 30);
    }
    if (s.bonusSpeed > 0) {
      const curSpeed = e[UNIT_SPEED + id] ?? 4;
      e[UNIT_SPEED + id] = Math.max(1, curSpeed - s.bonusSpeed);
    }
    e[UNIT_HELD_ITEM + id] = weapon.slot === "ranged" ? 1 : 0;
    this.prevHeld[id] = e[UNIT_HELD_ITEM + id] ?? 9;
    this.pushBurst(id, "pickup");
    return true;
  }

  private findArmouryPos(rt: LegacyRuntimeState, team: 0 | 1): { x: number; y: number } | null {
    const start = team === 0 ? 1 : 31;
    const end = team === 0 ? 30 : 60;
    const e = rt.denseState;
    for (let id = start; id <= end; id += 1) {
      if ((e[BLD_HP + id] ?? 0) <= 0 && (e[BLD_MAX_HP + id] ?? 0) <= 0) continue;
      const k = e[BLD_KIND + id] ?? -1;
      const p = e[BLD_PLANNED_KIND + id] ?? -1;
      if ((k === 0 || p === 0) && (e[BLD_WORK + id] ?? 0) === 0) {
        return { x: e[BLD_X + id] ?? 0, y: e[BLD_Y + id] ?? 0 };
      }
    }
    return null;
  }

  /**
   * Forges a custom weapon directly at the Armoury:
   * - Adds 1 to the team's Armoury store stock.
   * - Drops it right outside the Armoury so a villager can pick it up, OR
   *   equips it immediately on the closest free villager near the Armoury.
   */
  craftToArmoury(rt: LegacyRuntimeState, team: 0 | 1, weapon: CustomWeapon): { stockAdded: boolean; equippedId: number; dropped: boolean } {
    const storeRow = rt.mainArrays.aShort[team];
    let stockAdded = false;
    if (storeRow) {
      const stockIdx = weapon.slot === "ranged" ? 7 : 5;
      storeRow[stockIdx] = Math.min(99, (storeRow[stockIdx] ?? 0) + 1);
      stockAdded = true;
    }

    const startId = team === 0 ? 1 : 51;
    const endId = team === 0 ? 50 : 100;
    const e = rt.denseState;
    const armoury = this.findArmouryPos(rt, team);

    // Prefer an adult villager without a forged weapon standing closest to the Armoury.
    let bestId = 0;
    let bestDist = Infinity;
    for (let id = startId; id <= endId; id += 1) {
      if ((e[UNIT_HP + id] ?? 0) <= 0 || (e[UNIT_AGE + id] ?? 0) < 12) continue;
      if (this.unitWeapon.has(id)) continue;
      const vx = e[UNIT_X + id] ?? 0;
      const vy = e[UNIT_Y + id] ?? 0;
      const dist = armoury ? (vx - armoury.x) ** 2 + (vy - armoury.y) ** 2 : 0;
      if (dist <= 36 && dist < bestDist) {
        bestDist = dist;
        bestId = id;
      }
    }

    if (bestId > 0) {
      this.equipUnit(rt, bestId, weapon);
      return { stockAdded, equippedId: bestId, dropped: false };
    }

    // Otherwise drop the forged weapon right at the Armoury doorway for villagers to pick up!
    if (armoury) {
      const tick = rt.game.missionFrame ?? 0;
      this.droppedWeapons.push({
        id: this.nextDropId++,
        x: armoury.x,
        y: Math.min((rt.game.mapHeight || 32) - 1, armoury.y + 1),
        slot: weapon.slot,
        heldItem: weapon.slot === "ranged" ? 1 : 0,
        customWeapon: weapon,
        droppedAtTick: tick - 10, // Immediately pickable once a villager walks up
      });
      return { stockAdded, equippedId: 0, dropped: true };
    }

    return { stockAdded, equippedId: 0, dropped: false };
  }

  /** Drops a unit's weapon on the ground when they die. */
  private dropUnitWeapon(id: number, x: number, y: number, heldItem: number, tick: number): void {
    const custom = this.unitWeapon.get(id) ?? null;
    if (!custom && (heldItem < 0 || heldItem > 5)) return;
    this.unitWeapon.delete(id);
    const slot: "melee" | "ranged" = custom ? custom.slot : (heldItem === 1 || heldItem === 2 ? "ranged" : "melee");
    this.droppedWeapons.push({
      id: this.nextDropId++,
      x,
      y,
      slot,
      heldItem: heldItem >= 0 && heldItem <= 5 ? heldItem : (slot === "ranged" ? 1 : 0),
      customWeapon: custom,
      droppedAtTick: tick,
    });
    if (this.droppedWeapons.length > 40) this.droppedWeapons.shift();
  }

  /** Called once per gameplay tick from main.ts when loopMode === 1. */
  step(rt: LegacyRuntimeState, overrideWeapons?: CustomWeapon[]): void {
    if (rt.game.loopMode !== 1 || !rt.activeMap) return;
    const tick = rt.game.missionFrame ?? 0;

    if (tick < this.lastTick) this.reset();
    this.lastTick = tick;

    const e = rt.denseState;

    if (!this.initialized) {
      this.initialized = true;
      // Do NOT auto-equip weapons at match start — weapons are forged at the Armoury
      // or picked up from dropped weapons on the battlefield.
      for (let id = 1; id <= 100; id += 1) {
        this.prevHp[id] = e[UNIT_HP + id] ?? 0;
        this.prevHeld[id] = e[UNIT_HELD_ITEM + id] ?? 9;
        this.prevX[id] = e[UNIT_X + id] ?? 0;
        this.prevY[id] = e[UNIT_Y + id] ?? 0;
      }
      return;
    }

    // 1. Detect newly killed units and drop their weapon onto the ground
    for (let id = 1; id <= 100; id += 1) {
      const hp = e[UNIT_HP + id] ?? 0;
      const before = this.prevHp[id] ?? 0;
      if (before > 0 && hp <= 0) {
        this.dropUnitWeapon(id, this.prevX[id] ?? 0, this.prevY[id] ?? 0, this.prevHeld[id] ?? 9, tick);
        this.statuses.delete(id);
      }
    }

    // 2. Allow living adult villagers to pick up nearby dropped weapons
    for (let i = this.droppedWeapons.length - 1; i >= 0; i -= 1) {
      const drop = this.droppedWeapons[i]!;
      if (tick - drop.droppedAtTick < 4) continue;
      let picked = false;
      for (let id = 1; id <= 100; id += 1) {
        if ((e[UNIT_HP + id] ?? 0) <= 0 || (e[UNIT_AGE + id] ?? 0) < 12) continue;
        const ux = e[UNIT_X + id] ?? 0;
        const uy = e[UNIT_Y + id] ?? 0;
        if (Math.abs(ux - drop.x) > 1 || Math.abs(uy - drop.y) > 1) continue;

        const held = e[UNIT_HELD_ITEM + id] ?? 9;
        const hasCustom = this.unitWeapon.has(id);
        const canPickup = drop.customWeapon ? !hasCustom : held === 9;
        if (!canPickup) continue;

        if (drop.customWeapon) {
          this.equipUnit(rt, id, drop.customWeapon);
        } else {
          e[UNIT_HELD_ITEM + id] = drop.heldItem;
          this.pushBurst(id, "pickup");
        }
        this.droppedWeapons.splice(i, 1);
        picked = true;
        break;
      }
      if (picked) continue;
    }

    // 3. Detect newly damaged units from this tick's combat:
    //    - Emit a target-tracking projectile for any ranged throw (so animations always land on the target)
    //    - Trigger custom weapon bonus damage & on-hit effects when rt.customWeaponsEnabled is ON
    const customOn = rt.customWeaponsEnabled !== false;
    for (let targetId = 1; targetId <= 100; targetId += 1) {
      const hp = e[UNIT_HP + targetId] ?? 0;
      const before = this.prevHp[targetId] ?? 0;
      if (hp > 0 && before > 0 && hp < before) {
        const dmgTaken = before - hp;
        const attacker = this.findAttacker(rt, targetId);
        if (attacker) {
          const ax = e[UNIT_X + attacker.id] ?? 0;
          const ay = e[UNIT_Y + attacker.id] ?? 0;
          const tx = e[UNIT_X + targetId] ?? 0;
          const ty = e[UNIT_Y + targetId] ?? 0;
          const dist = Math.hypot(ax - tx, ay - ty);
          const held = e[UNIT_HELD_ITEM + attacker.id] ?? 9;
          const isRanged = attacker.weapon?.slot === "ranged" || held === 1 || held === 2 || dist > 1.8;
          if (isRanged && dist <= 8.5) {
            const firstFx = customOn && attacker.weapon && attacker.weapon.effects.length > 0
              ? EFFECT_META[attacker.weapon.effects[0]!.id]
              : null;
            this.projectiles.push({
              id: this.nextProjId++,
              fromCol: ax + (e[UNIT_OFFSET_X + attacker.id] ?? 0) / 22,
              fromRow: ay + (e[UNIT_OFFSET_Y + attacker.id] ?? 0) / 16,
              targetId,
              lastTargetCol: tx + (e[UNIT_OFFSET_X + targetId] ?? 0) / 22,
              lastTargetRow: ty + (e[UNIT_OFFSET_Y + targetId] ?? 0) / 16,
              icon: held === 1 ? "🪨" : "🔱",
              fxEmoji: firstFx ? firstFx.emoji : "",
              fxColor: firstFx ? firstFx.color : "#fde047",
              createdAt: performance.now(),
              durationMs: Math.max(160, Math.min(380, dist * 55)),
            });
            if (this.projectiles.length > 40) this.projectiles.shift();
          }
          if (customOn && attacker.weapon) {
            this.applyOnHit(rt, attacker.id, targetId, dmgTaken, attacker.weapon, tick);
          }
        }
      }
    }

    // 4. Tick active status effects (stun, flame, frost, poison) AFTER hit detection
    //    so burn/poison DoT never re-triggers on-hit effects on the same tick.
    if (customOn) {
      this.tickStatuses(rt, tick);
    } else if (this.statuses.size > 0) {
      this.statuses.clear();
    }

    // 5. Optional: keep unused override parameter lint-clean (used only in tests/extensions)
    void overrideWeapons;
    void loadCustomWeapons;

    // 6. Snapshot state for next tick
    for (let id = 1; id <= 100; id += 1) {
      this.prevHp[id] = e[UNIT_HP + id] ?? 0;
      this.prevHeld[id] = e[UNIT_HELD_ITEM + id] ?? 9;
      this.prevX[id] = e[UNIT_X + id] ?? 0;
      this.prevY[id] = e[UNIT_Y + id] ?? 0;
    }
  }

  private findAttacker(rt: LegacyRuntimeState, targetId: number): { id: number; weapon: CustomWeapon | null } | null {
    const e = rt.denseState;
    const tx = e[UNIT_X + targetId] ?? -1;
    const ty = e[UNIT_Y + targetId] ?? -1;
    const targetTeam = targetId <= 50 ? 0 : 1;

    let bestId = 0;
    let bestWeapon: CustomWeapon | null = null;
    let bestDistSq = Infinity;

    const aStart = targetTeam === 0 ? 51 : 1;
    const aEnd = targetTeam === 0 ? 100 : 50;
    for (let id = aStart; id <= aEnd; id += 1) {
      if ((e[UNIT_HP + id] ?? 0) <= 0) continue;
      const weapon = this.unitWeapon.get(id) ?? null;
      const held = e[UNIT_HELD_ITEM + id] ?? 9;
      const isRanged = weapon?.slot === "ranged" || held === 1 || held === 2;
      const maxRange = isRanged ? 8 : 2.2;
      const ax = e[UNIT_X + id] ?? -1;
      const ay = e[UNIT_Y + id] ?? -1;
      const distSq = (ax - tx) ** 2 + (ay - ty) ** 2;
      if (distSq <= maxRange * maxRange && distSq < bestDistSq) {
        bestDistSq = distSq;
        bestId = id;
        bestWeapon = weapon;
      }
    }

    return bestId > 0 ? { id: bestId, weapon: bestWeapon } : null;
  }

  private ensureStatus(unitId: number, e: Int16Array | Int8Array): ActiveStatus {
    let st = this.statuses.get(unitId);
    if (!st) {
      st = {
        stunUntil: 0,
        stunX: e[UNIT_X + unitId] ?? 0,
        stunY: e[UNIT_Y + unitId] ?? 0,
        flameUntil: 0,
        flameDmg: 0,
        poisonUntil: 0,
        poisonDmg: 0,
        frostUntil: 0,
        frostSavedSpeed: e[UNIT_SPEED + unitId] ?? 4,
      };
      this.statuses.set(unitId, st);
    }
    return st;
  }

  private applyOnHit(
    rt: LegacyRuntimeState,
    attackerId: number,
    targetId: number,
    baseDmg: number,
    weapon: CustomWeapon,
    tick: number,
  ): void {
    const e = rt.denseState;
    let totalBonusDmg = weapon.stats.bonusAttack;

    for (const eff of weapon.effects) {
      if (Math.random() * 100 >= eff.chance) continue;

      switch (eff.id) {
        case "crit": {
          totalBonusDmg += eff.power;
          this.pushBurst(targetId, "crit");
          break;
        }
        case "stun": {
          const st = this.ensureStatus(targetId, e);
          st.stunUntil = Math.max(st.stunUntil, tick + eff.power * TICKS_PER_SEC);
          st.stunX = e[UNIT_X + targetId] ?? 0;
          st.stunY = e[UNIT_Y + targetId] ?? 0;
          this.pushBurst(targetId, "stun");
          break;
        }
        case "flame": {
          const st = this.ensureStatus(targetId, e);
          st.flameUntil = Math.max(st.flameUntil, tick + 4 * TICKS_PER_SEC);
          st.flameDmg = Math.max(st.flameDmg, eff.power);
          this.pushBurst(targetId, "flame");
          break;
        }
        case "poison": {
          const st = this.ensureStatus(targetId, e);
          st.poisonUntil = Math.max(st.poisonUntil, tick + 6 * TICKS_PER_SEC);
          st.poisonDmg = Math.max(st.poisonDmg, eff.power);
          this.pushBurst(targetId, "poison");
          break;
        }
        case "frost": {
          const st = this.ensureStatus(targetId, e);
          if (tick >= st.frostUntil) {
            st.frostSavedSpeed = e[UNIT_SPEED + targetId] ?? 4;
            e[UNIT_SPEED + targetId] = clampByte(st.frostSavedSpeed + 3, 2, 12);
          }
          st.frostUntil = Math.max(st.frostUntil, tick + eff.power * TICKS_PER_SEC);
          this.pushBurst(targetId, "frost");
          break;
        }
        case "lifesteal": {
          const heal = Math.max(1, Math.round(((baseDmg + totalBonusDmg) * eff.power) / 100));
          const maxHp = e[UNIT_MAX_HP + attackerId] ?? 60;
          e[UNIT_HP + attackerId] = Math.min(maxHp, (e[UNIT_HP + attackerId] ?? 0) + heal);
          this.pushBurst(attackerId, "lifesteal");
          break;
        }
      }
    }

    if (totalBonusDmg > 0) {
      e[UNIT_HP + targetId] = Math.max(1, (e[UNIT_HP + targetId] ?? 1) - totalBonusDmg);
    }
  }

  private tickStatuses(rt: LegacyRuntimeState, tick: number): void {
    const e = rt.denseState;
    for (const [id, st] of this.statuses) {
      if ((e[UNIT_HP + id] ?? 0) <= 0) {
        this.statuses.delete(id);
        continue;
      }

      if (tick < st.stunUntil) {
        e[UNIT_X + id] = st.stunX;
        e[UNIT_Y + id] = st.stunY;
        e[UNIT_OFFSET_X + id] = 0;
        e[UNIT_OFFSET_Y + id] = 0;
        e[UNIT_TIMER + id] = 0;
      }

      if (tick < st.flameUntil && tick % 8 === 0) {
        e[UNIT_HP + id] = Math.max(1, (e[UNIT_HP + id] ?? 1) - st.flameDmg);
        this.pushBurst(id, "flame");
      }

      if (tick < st.poisonUntil && tick % 12 === 0) {
        e[UNIT_HP + id] = Math.max(1, (e[UNIT_HP + id] ?? 1) - st.poisonDmg);
        this.pushBurst(id, "poison");
      }

      if (st.frostUntil > 0 && tick >= st.frostUntil) {
        e[UNIT_SPEED + id] = st.frostSavedSpeed;
        st.frostUntil = 0;
      }

      if (tick >= st.stunUntil && tick >= st.flameUntil && tick >= st.poisonUntil && st.frostUntil === 0) {
        this.statuses.delete(id);
      }
    }
  }
}

export const customWeaponEffects = new CustomWeaponEffectsController();
