/**
 * Runtime controller for custom weapons forged before the game starts.
 * - On match start, applies enabled custom weapon stat bonuses to equipped villagers.
 * - Each tick, watches for combat HP drops and triggers weapon bonus damage & on-hit effects
 *   (Stun, Flame, Frost, Poison, Lifesteal, Crit).
 */

import type { LegacyRuntimeState } from "../../core/LegacyRuntimeState";
import {
  UNIT_AGE,
  UNIT_HELD_ITEM,
  UNIT_HP,
  UNIT_MAX_HP,
  UNIT_MELEE_SKILL,
  UNIT_RANGED_SKILL,
  UNIT_SCOUT_SKILL,
  UNIT_SPEED,
  UNIT_TIMER,
  UNIT_X,
  UNIT_Y,
} from "../../core/DenseLayout";
import { loadCustomWeapons, type CustomWeapon } from "../../editor/CustomWeapon";

const TICKS_PER_SEC = 8;

interface ActiveStatus {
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

const clampByte = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, Math.round(v)));

class CustomWeaponEffectsController {
  private applied = false;
  private lastTick = -1;
  private readonly prevHp = new Int16Array(101);
  private readonly prevHeld = new Int8Array(101);
  private readonly unitWeapon = new Map<number, CustomWeapon>();
  private readonly statuses = new Map<number, ActiveStatus>();

  reset(): void {
    this.applied = false;
    this.lastTick = -1;
    this.prevHp.fill(0);
    this.prevHeld.fill(9);
    this.unitWeapon.clear();
    this.statuses.clear();
  }

  getEquippedWeapon(unitId: number): CustomWeapon | null {
    return this.unitWeapon.get(unitId) ?? null;
  }

  /** Equips a forged weapon onto a specific villager, applying its stat bonuses & on-hit effects immediately. */
  equipUnit(rt: LegacyRuntimeState, id: number, weapon: CustomWeapon): boolean {
    const e = rt.denseState;
    if ((e[UNIT_HP + id] ?? 0) <= 0 || (e[UNIT_AGE + id] ?? 0) < 12) return false;
    const prev = this.unitWeapon.get(id);
    // Avoid double-stacking the exact same weapon's stat bonuses on the same unit.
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
    if ((e[UNIT_HELD_ITEM + id] ?? 9) === 9) {
      e[UNIT_HELD_ITEM + id] = weapon.slot === "ranged" ? 1 : 0;
    }
    this.prevHeld[id] = e[UNIT_HELD_ITEM + id] ?? 9;
    return true;
  }

  /**
   * Pushes a forged custom weapon into the team's Armoury store stock and equips it
   * onto the best available villager immediately so its stats & effects are active.
   */
  craftToArmoury(rt: LegacyRuntimeState, team: 0 | 1, weapon: CustomWeapon): { stockAdded: boolean; equippedId: number } {
    const storeRow = rt.mainArrays.aShort[team];
    let stockAdded = false;
    if (storeRow) {
      // Store weapon stock slots: 5..10 (5 = melee/club slot, 7 = ranged/spear slot)
      const stockIdx = weapon.slot === "ranged" ? 7 : 5;
      storeRow[stockIdx] = Math.min(99, (storeRow[stockIdx] ?? 0) + 1);
      stockAdded = true;
    }

    const startId = team === 0 ? 1 : 51;
    const endId = team === 0 ? 50 : 100;
    const e = rt.denseState;
    let bestId = 0;
    let bestScore = -1;
    for (let id = startId; id <= endId; id += 1) {
      if ((e[UNIT_HP + id] ?? 0) <= 0 || (e[UNIT_AGE + id] ?? 0) < 12) continue;
      if (this.unitWeapon.get(id)?.id === weapon.id) continue;
      const skill = weapon.slot === "ranged" ? (e[UNIT_RANGED_SKILL + id] ?? 0) : (e[UNIT_MELEE_SKILL + id] ?? 0);
      const bareBonus = (e[UNIT_HELD_ITEM + id] ?? 9) === 9 ? 5 : 0;
      const score = skill + bareBonus;
      if (score > bestScore) {
        bestScore = score;
        bestId = id;
      }
    }
    if (bestId > 0) {
      this.equipUnit(rt, bestId, weapon);
    }
    return { stockAdded, equippedId: bestId };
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

  /** Called once per gameplay tick from main.ts when loopMode === 1. */
  step(rt: LegacyRuntimeState, overrideWeapons?: CustomWeapon[]): void {
    if (rt.game.loopMode !== 1 || !rt.activeMap) return;
    const tick = rt.game.missionFrame ?? 0;

    // Detect fresh match / map load
    if (tick < this.lastTick) this.reset();
    this.lastTick = tick;

    const e = rt.denseState;
    const enabledList = (overrideWeapons ?? loadCustomWeapons()).filter((w) => w.enabled);

    if (!this.applied) {
      this.applied = true;
      if (enabledList.length > 0) {
        const team: 0 | 1 = rt.multiplayerActive ? rt.multiplayerTeam : 0;
        // Also seed the Armoury store stock so enabled forged weapons are immediately in the Armoury.
        const storeRow = rt.mainArrays.aShort[team];
        if (storeRow) {
          for (const w of enabledList) {
            const idx = w.slot === "ranged" ? 7 : 5;
            storeRow[idx] = Math.min(99, (storeRow[idx] ?? 0) + 1);
          }
        }
        this.applyToTeam(rt, team, enabledList);
      }
      for (let id = 1; id <= 100; id += 1) {
        this.prevHp[id] = e[UNIT_HP + id] ?? 0;
        this.prevHeld[id] = e[UNIT_HELD_ITEM + id] ?? 9;
      }
      return;
    }

    // 0. Bind forged weapon stats & effects whenever a villager equips a weapon from the Armoury/Store
    if (enabledList.length > 0) {
      const team: 0 | 1 = rt.multiplayerActive ? rt.multiplayerTeam : 0;
      const startId = team === 0 ? 1 : 51;
      const endId = team === 0 ? 50 : 100;
      for (let id = startId; id <= endId; id += 1) {
        const held = e[UNIT_HELD_ITEM + id] ?? 9;
        const was = this.prevHeld[id] ?? 9;
        if (held !== was && held >= 0 && held <= 5 && !this.unitWeapon.has(id)) {
          const wantRanged = held === 1 || held === 2;
          const match = enabledList.find((w) => (wantRanged ? w.slot === "ranged" : w.slot === "melee")) ?? enabledList[0];
          if (match) this.equipUnit(rt, id, match);
        }
      }
    }

    // 1. Detect newly damaged units from this tick's combat and trigger attacker's custom weapon effects
    for (let targetId = 1; targetId <= 100; targetId += 1) {
      const hp = e[UNIT_HP + targetId] ?? 0;
      const before = this.prevHp[targetId] ?? 0;
      if (hp > 0 && before > 0 && hp < before) {
        const dmgTaken = before - hp;
        const attacker = this.findAttacker(rt, targetId);
        if (attacker) {
          this.applyOnHit(rt, attacker.id, targetId, dmgTaken, attacker.weapon, tick);
        }
      }
    }

    // 2. Tick active status effects (stun, flame, frost, poison) AFTER hit detection
    //    so burn/poison DoT never re-triggers on-hit effects on the same tick.
    this.tickStatuses(rt, tick);

    // 3. Snapshot HP & held item for next tick
    for (let id = 1; id <= 100; id += 1) {
      this.prevHp[id] = e[UNIT_HP + id] ?? 0;
      this.prevHeld[id] = e[UNIT_HELD_ITEM + id] ?? 9;
    }
  }

  private applyToTeam(rt: LegacyRuntimeState, team: 0 | 1, enabled: CustomWeapon[]): void {
    const startId = team === 0 ? 1 : 51;
    const endId = team === 0 ? 50 : 100;
    const e = rt.denseState;
    const meleeWeapons = enabled.filter((w) => w.slot === "melee");
    const rangedWeapons = enabled.filter((w) => w.slot === "ranged");

    let mIdx = 0;
    let rIdx = 0;
    for (let id = startId; id <= endId; id += 1) {
      if ((e[UNIT_HP + id] ?? 0) <= 0 || (e[UNIT_AGE + id] ?? 0) < 12) continue;

      const meleeSkill = e[UNIT_MELEE_SKILL + id] ?? 0;
      const rangedSkill = e[UNIT_RANGED_SKILL + id] ?? 0;

      let chosen: CustomWeapon | null = null;
      if (meleeWeapons.length > 0 && (rangedWeapons.length === 0 || meleeSkill >= rangedSkill)) {
        chosen = meleeWeapons[mIdx % meleeWeapons.length]!;
        mIdx += 1;
      } else if (rangedWeapons.length > 0) {
        chosen = rangedWeapons[rIdx % rangedWeapons.length]!;
        rIdx += 1;
      }
      if (!chosen) continue;

      this.unitWeapon.set(id, chosen);

      // Apply stat bonuses safely within signed-byte limits
      const s = chosen.stats;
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
      // Show a weapon in hand if bare-handed
      if ((e[UNIT_HELD_ITEM + id] ?? 9) === 9) {
        e[UNIT_HELD_ITEM + id] = chosen.slot === "ranged" ? 1 : 0;
      }
    }
  }

  private findAttacker(rt: LegacyRuntimeState, targetId: number): { id: number; weapon: CustomWeapon } | null {
    const e = rt.denseState;
    const tx = e[UNIT_X + targetId] ?? -1;
    const ty = e[UNIT_Y + targetId] ?? -1;
    const targetTeam = targetId <= 50 ? 0 : 1;

    let bestId = 0;
    let bestWeapon: CustomWeapon | null = null;
    let bestDistSq = Infinity;

    for (const [id, weapon] of this.unitWeapon) {
      const attackerTeam = id <= 50 ? 0 : 1;
      if (attackerTeam === targetTeam) continue;
      if ((e[UNIT_HP + id] ?? 0) <= 0) continue;

      const ax = e[UNIT_X + id] ?? -1;
      const ay = e[UNIT_Y + id] ?? -1;
      const distSq = (ax - tx) ** 2 + (ay - ty) ** 2;
      const maxRange = weapon.slot === "ranged" ? 7 : 2;
      if (distSq <= maxRange * maxRange && distSq < bestDistSq) {
        bestDistSq = distSq;
        bestId = id;
        bestWeapon = weapon;
      }
    }

    return bestWeapon ? { id: bestId, weapon: bestWeapon } : null;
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
          break;
        }
        case "stun": {
          const st = this.ensureStatus(targetId, e);
          st.stunUntil = Math.max(st.stunUntil, tick + eff.power * TICKS_PER_SEC);
          st.stunX = e[UNIT_X + targetId] ?? 0;
          st.stunY = e[UNIT_Y + targetId] ?? 0;
          break;
        }
        case "flame": {
          const st = this.ensureStatus(targetId, e);
          st.flameUntil = Math.max(st.flameUntil, tick + 4 * TICKS_PER_SEC);
          st.flameDmg = Math.max(st.flameDmg, eff.power);
          break;
        }
        case "poison": {
          const st = this.ensureStatus(targetId, e);
          st.poisonUntil = Math.max(st.poisonUntil, tick + 6 * TICKS_PER_SEC);
          st.poisonDmg = Math.max(st.poisonDmg, eff.power);
          break;
        }
        case "frost": {
          const st = this.ensureStatus(targetId, e);
          if (tick >= st.frostUntil) {
            st.frostSavedSpeed = e[UNIT_SPEED + targetId] ?? 4;
            e[UNIT_SPEED + targetId] = clampByte(st.frostSavedSpeed + 3, 2, 12);
          }
          st.frostUntil = Math.max(st.frostUntil, tick + eff.power * TICKS_PER_SEC);
          break;
        }
        case "lifesteal": {
          const heal = Math.max(1, Math.round(((baseDmg + totalBonusDmg) * eff.power) / 100));
          const maxHp = e[UNIT_MAX_HP + attackerId] ?? 60;
          e[UNIT_HP + attackerId] = Math.min(maxHp, (e[UNIT_HP + attackerId] ?? 0) + heal);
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
        e[UNIT_TIMER + id] = 0;
      }

      if (tick < st.flameUntil && tick % 8 === 0) {
        e[UNIT_HP + id] = Math.max(1, (e[UNIT_HP + id] ?? 1) - st.flameDmg);
      }

      if (tick < st.poisonUntil && tick % 12 === 0) {
        e[UNIT_HP + id] = Math.max(1, (e[UNIT_HP + id] ?? 1) - st.poisonDmg);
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
