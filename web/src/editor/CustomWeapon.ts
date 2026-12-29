/**
 * Custom weapon definitions, validation, localStorage persistence, and JSON export/import.
 * Used by the pre-game Weapon Forge UI and the per-tick CustomWeaponEffects runtime controller.
 */

export type WeaponEffectId = "stun" | "flame" | "frost" | "poison" | "lifesteal" | "crit";

export interface WeaponEffect {
  id: WeaponEffectId;
  /** Proc chance on hit, 10..100 (%). */
  chance: number;
  /** Magnitude (seconds for stun/frost, dmg/tick for flame/poison, heal% for lifesteal, bonus dmg for crit). */
  power: number;
}

export interface WeaponStatBonuses {
  /** Extra Max HP & starting HP added to equipped villagers (0..60). */
  bonusHp: number;
  /** Extra flat damage applied on hit (0..15). */
  bonusAttack: number;
  /** Extra melee skill added to equipped villagers (0..10). */
  bonusMelee: number;
  /** Extra ranged skill added to equipped villagers (0..10). */
  bonusRanged: number;
  /** Extra scout skill added to equipped villagers (0..10). */
  bonusScout: number;
  /** Movement speed boost (lowers ticks/step, 0..3). */
  bonusSpeed: number;
}

export type WeaponSlot = "melee" | "ranged";
export type WeaponIcon = "club" | "spear" | "axe" | "bow";

export interface CustomWeapon {
  id: string;
  name: string;
  slot: WeaponSlot;
  icon: WeaponIcon;
  stats: WeaponStatBonuses;
  effects: WeaponEffect[];
  enabled: boolean;
}

export interface CustomWeaponSetup {
  format: "prehistoric-tribes-weapons-v1";
  exportedAt: string;
  weapons: CustomWeapon[];
}

export const EFFECT_META: Record<
  WeaponEffectId,
  {
    label: string;
    emoji: string;
    color: string;
    unit: string;
    minPower: number;
    maxPower: number;
    defaultPower: number;
    defaultChance: number;
    desc: string;
  }
> = {
  stun: {
    label: "Stun",
    emoji: "⚡",
    color: "#facc15",
    unit: "s",
    minPower: 1,
    maxPower: 5,
    defaultPower: 2,
    defaultChance: 25,
    desc: "Stops the target from moving or acting.",
  },
  flame: {
    label: "Flame",
    emoji: "🔥",
    color: "#fb923c",
    unit: "dmg",
    minPower: 1,
    maxPower: 8,
    defaultPower: 3,
    defaultChance: 35,
    desc: "Ignites the target, burning HP over time.",
  },
  frost: {
    label: "Frost",
    emoji: "❄",
    color: "#38bdf8",
    unit: "s",
    minPower: 1,
    maxPower: 6,
    defaultPower: 3,
    defaultChance: 35,
    desc: "Chills the target, slowing their movement.",
  },
  poison: {
    label: "Poison",
    emoji: "☠",
    color: "#4ade80",
    unit: "dmg",
    minPower: 1,
    maxPower: 6,
    defaultPower: 2,
    defaultChance: 30,
    desc: "Venom deals steady HP damage over time.",
  },
  lifesteal: {
    label: "Lifesteal",
    emoji: "🩸",
    color: "#f43f5e",
    unit: "%",
    minPower: 10,
    maxPower: 80,
    defaultPower: 25,
    defaultChance: 45,
    desc: "Restores attacker HP on hit.",
  },
  crit: {
    label: "Crit",
    emoji: "💥",
    color: "#e879f9",
    unit: "dmg",
    minPower: 2,
    maxPower: 20,
    defaultPower: 6,
    defaultChance: 20,
    desc: "Chance to strike for burst bonus damage.",
  },
};

export const ALL_EFFECT_IDS: readonly WeaponEffectId[] = [
  "stun",
  "flame",
  "frost",
  "poison",
  "lifesteal",
  "crit",
];

const STORAGE_KEY = "pt.customWeapons";

const clamp = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : lo;

export function createWeaponId(): string {
  return `wpn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function getDefaultWeapons(): CustomWeapon[] {
  return [
    {
      id: "preset_thunder_club",
      name: "Thunder Club",
      slot: "melee",
      icon: "club",
      stats: {
        bonusHp: 15,
        bonusAttack: 4,
        bonusMelee: 3,
        bonusRanged: 0,
        bonusScout: 0,
        bonusSpeed: 1,
      },
      effects: [{ id: "stun", chance: 30, power: 2 }],
      enabled: false,
    },
    {
      id: "preset_ember_spear",
      name: "Ember Spear",
      slot: "ranged",
      icon: "spear",
      stats: {
        bonusHp: 5,
        bonusAttack: 3,
        bonusMelee: 0,
        bonusRanged: 3,
        bonusScout: 1,
        bonusSpeed: 0,
      },
      effects: [{ id: "flame", chance: 40, power: 3 }],
      enabled: false,
    },
  ];
}

export function sanitizeWeapon(raw: unknown): CustomWeapon | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 32) : "Custom Weapon";
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim().slice(0, 40) : createWeaponId();
  const slot: WeaponSlot = obj.slot === "ranged" ? "ranged" : "melee";
  const validIcons: WeaponIcon[] = ["club", "spear", "axe", "bow"];
  const icon: WeaponIcon = validIcons.includes(obj.icon as WeaponIcon)
    ? (obj.icon as WeaponIcon)
    : slot === "ranged"
      ? "spear"
      : "club";

  const rs = (obj.stats && typeof obj.stats === "object" ? obj.stats : {}) as Record<string, unknown>;
  const stats: WeaponStatBonuses = {
    bonusHp: clamp(Number(rs.bonusHp ?? 0), 0, 60),
    bonusAttack: clamp(Number(rs.bonusAttack ?? 0), 0, 15),
    bonusMelee: clamp(Number(rs.bonusMelee ?? 0), 0, 10),
    bonusRanged: clamp(Number(rs.bonusRanged ?? 0), 0, 10),
    bonusScout: clamp(Number(rs.bonusScout ?? 0), 0, 10),
    bonusSpeed: clamp(Number(rs.bonusSpeed ?? 0), 0, 3),
  };

  const effects: WeaponEffect[] = [];
  const seen = new Set<WeaponEffectId>();
  if (Array.isArray(obj.effects)) {
    for (const item of obj.effects) {
      if (!item || typeof item !== "object") continue;
      const e = item as Record<string, unknown>;
      const eid = e.id as WeaponEffectId;
      if (!ALL_EFFECT_IDS.includes(eid) || seen.has(eid)) continue;
      seen.add(eid);
      const meta = EFFECT_META[eid];
      effects.push({
        id: eid,
        chance: clamp(Number(e.chance ?? meta.defaultChance), 10, 100),
        power: clamp(Number(e.power ?? meta.defaultPower), meta.minPower, meta.maxPower),
      });
    }
  }

  return {
    id,
    name,
    slot,
    icon,
    stats,
    effects,
    enabled: Boolean(obj.enabled),
  };
}

export function loadCustomWeapons(): CustomWeapon[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return getDefaultWeapons();
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.weapons) ? parsed.weapons : [];
    const clean = list.map(sanitizeWeapon).filter((w: CustomWeapon | null): w is CustomWeapon => w !== null);
    return clean.length > 0 ? clean : getDefaultWeapons();
  } catch {
    return getDefaultWeapons();
  }
}

export function saveCustomWeapons(weapons: CustomWeapon[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(weapons));
  } catch {
    /* ignore storage quota errors */
  }
}

export function exportWeaponSetupJson(weapons: CustomWeapon[]): string {
  const payload: CustomWeaponSetup = {
    format: "prehistoric-tribes-weapons-v1",
    exportedAt: new Date().toISOString(),
    weapons,
  };
  return JSON.stringify(payload, null, 2);
}

export function parseWeaponSetupJson(raw: string): CustomWeapon[] {
  const parsed = JSON.parse(raw);
  const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.weapons) ? parsed.weapons : null;
  if (!arr) throw new Error("Invalid weapon setup JSON: expected a weapons array.");
  const clean = arr.map(sanitizeWeapon).filter((w: CustomWeapon | null): w is CustomWeapon => w !== null);
  if (clean.length === 0) throw new Error("No valid weapons found in file.");
  return clean;
}

export function downloadWeaponSetup(weapons: CustomWeapon[], filename = "custom-weapons.json"): void {
  const json = exportWeaponSetupJson(weapons);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
