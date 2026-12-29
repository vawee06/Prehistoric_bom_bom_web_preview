import type { LegacyRuntimeState } from "../../core/LegacyRuntimeState";
import {
  BLD_HP,
  BLD_KIND,
  BLD_MAX_HP,
  BLD_WORK,
  BLD_X,
  BLD_Y,
  UNIT_AGE,
  UNIT_CARRY_AMOUNT,
  UNIT_FLAGS,
  UNIT_HAPPINESS,
  UNIT_HP,
  UNIT_JOB_TYPE,
  UNIT_ORDER,
  UNIT_TYPE,
  UNIT_X,
  UNIT_Y,
} from "../../core/DenseLayout";

export type WeatherMode = "clear" | "rain" | "storm";

const SHELTER_CHECK_INTERVAL = 32; // ~4s at 8 ticks/s
const WEATHER_MIN_DURATION = 240; // ~30s
const WEATHER_MAX_DURATION = 440; // ~55s

function pickRandomWeather(current: WeatherMode): WeatherMode {
  const r = Math.random();
  let next: WeatherMode = r < 0.45 ? "clear" : r < 0.75 ? "rain" : "storm";
  if (next === current) next = current === "clear" ? "rain" : current === "rain" ? "storm" : "clear";
  return next;
}

class WeatherEffectsController {
  private lastShelterTick = -999;
  private nextWeatherChangeTick = -1;
  private readonly shelterCooldownUntil = new Map<number, number>();

  reset(): void {
    this.lastShelterTick = -999;
    this.nextWeatherChangeTick = -1;
    this.shelterCooldownUntil.clear();
  }

  /** Called once per gameplay tick from main.ts when loopMode === 1. */
  step(rt: LegacyRuntimeState): void {
    if (rt.game.loopMode !== 1 || !rt.activeMap) return;
    const tick = rt.game.missionFrame ?? 0;

    // In 2P online mode, Host drives shared random weather and broadcasts changes to Guest.
    if (rt.multiplayerActive && rt.multiplayerTeam === 0) {
      if (this.nextWeatherChangeTick < 0) {
        this.nextWeatherChangeTick = tick + WEATHER_MIN_DURATION + Math.floor(Math.random() * (WEATHER_MAX_DURATION - WEATHER_MIN_DURATION));
      } else if (tick >= this.nextWeatherChangeTick) {
        const next = pickRandomWeather(rt.currentWeather);
        rt.currentWeather = next;
        rt.sendMultiplayerWeather?.(next);
        this.nextWeatherChangeTick = tick + WEATHER_MIN_DURATION + Math.floor(Math.random() * (WEATHER_MAX_DURATION - WEATHER_MIN_DURATION));
      }
    }

    // Only apply storm shelter behavior during thunderstorms.
    if (rt.currentWeather !== "storm") return;
    if (tick - this.lastShelterTick < SHELTER_CHECK_INTERVAL) return;
    this.lastShelterTick = tick;

    this.applyStormToTeam(rt, 0, tick);
    this.applyStormToTeam(rt, 1, tick);
  }

  private applyStormToTeam(rt: LegacyRuntimeState, team: 0 | 1, tick: number): void {
    const startId = team === 0 ? 1 : 51;
    const endId = team === 0 ? 50 : 100;
    const e = rt.denseState;
    const shelters = this.findShelters(rt, team);

    for (let id = startId; id <= endId; id += 1) {
      if ((e[UNIT_HP + id] ?? 0) <= 0 || (e[UNIT_AGE + id] ?? 0) < 12) continue;
      const ux = e[UNIT_X + id] ?? -1;
      const uy = e[UNIT_Y + id] ?? -1;
      // Villager is already sheltered inside a building.
      if (rt.gridC[uy]?.[ux] !== id) continue;

      const flags = e[UNIT_FLAGS + id] ?? 0;
      if (flags & 96) continue; // Respect Call to arms / Form up.
      const order = e[UNIT_ORDER + id] ?? 0;
      if (order === 2) continue; // Respect active manual/combat orders.
      if ((e[UNIT_CARRY_AMOUNT + id] ?? 0) > 0) continue; // Let carriers drop cargo first.

      // Gentle outdoor storm mood drop (floored at 20 so it never triggers collapse).
      const happy = e[UNIT_HAPPINESS + id] ?? 50;
      if (happy > 20 && tick % 96 < SHELTER_CHECK_INTERVAL) {
        e[UNIT_HAPPINESS + id] = Math.max(20, happy - 1);
      }

      const cooldown = this.shelterCooldownUntil.get(id) ?? 0;
      if (tick < cooldown) continue;

      const type = e[UNIT_TYPE + id] ?? 0;
      const job = e[UNIT_JOB_TYPE + id] ?? 0;
      const isIdleOrGather = type === 69 || job === 69 || (job >= 10 && job <= 30);
      if (!isIdleOrGather) continue;

      // Chance to duck into the nearest friendly Hut or Chief's Hut during a thunderstorm.
      if (shelters.length === 0 || Math.random() > 0.35) continue;
      let best = shelters[0]!;
      let bestDist = (best.x - ux) ** 2 + (best.y - uy) ** 2;
      for (let i = 1; i < shelters.length; i += 1) {
        const s = shelters[i]!;
        const d = (s.x - ux) ** 2 + (s.y - uy) ** 2;
        if (d < bestDist) {
          bestDist = d;
          best = s;
        }
      }
      rt.stepLegacyA2(id, -best.id, { x: best.x, y: best.y, run: true });
      this.shelterCooldownUntil.set(id, tick + 160);
    }
  }

  private findShelters(rt: LegacyRuntimeState, team: 0 | 1): { id: number; x: number; y: number }[] {
    const start = team === 0 ? 1 : 31;
    const end = team === 0 ? 30 : 60;
    const e = rt.denseState;
    const list: { id: number; x: number; y: number }[] = [];
    for (let id = start; id <= end; id += 1) {
      if ((e[BLD_HP + id] ?? 0) <= 0 && (e[BLD_MAX_HP + id] ?? 0) <= 0) continue;
      const kind = e[BLD_KIND + id] ?? -1;
      if ((kind === 2 || kind === 3) && (e[BLD_WORK + id] ?? 0) === 0) {
        list.push({ id, x: e[BLD_X + id] ?? 0, y: e[BLD_Y + id] ?? 0 });
      }
    }
    return list;
  }
}

export const weatherEffects = new WeatherEffectsController();
