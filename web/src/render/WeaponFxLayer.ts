/**
 * World-space canvas overlay for:
 * 1. Elemental weapon effect sprites on units carrying forged custom weapons (e.g. fire on a Flame Spear).
 * 2. Continuous animated status sprites on affected enemies (Flame burn, Stun bolts, Frost aura, Poison bubbles).
 * 3. One-shot hit/pickup burst popups (Crit, Lifesteal, Pickup).
 * 4. Dropped weapons on the ground when villagers die (glowing ring + weapon + effect badge).
 */

import type { LegacyRuntimeState } from "../core/LegacyRuntimeState";
import type { WideScreen } from "../WideScreen";
import { UNIT_HP, UNIT_OFFSET_X, UNIT_OFFSET_Y, UNIT_X, UNIT_Y } from "../core/DenseLayout";
import { EFFECT_META } from "../editor/CustomWeapon";
import { customWeaponEffects } from "../sim/tribe/CustomWeaponEffects";

const BURST_LIFETIME_MS = 650;
const ICON_EMOJI: Record<string, string> = {
  club: "🏏",
  spear: "🔱",
  axe: "🪓",
  bow: "🏹",
};

const BURST_EMOJI: Record<string, string> = {
  flame: "🔥",
  stun: "⚡",
  frost: "❄",
  poison: "☠",
  lifesteal: "💚",
  crit: "💥",
  pickup: "✨",
};

export function attachWeaponFxLayer(host: HTMLElement): { draw(rt: LegacyRuntimeState, screen: WideScreen): void } {
  const canvas = document.createElement("canvas");
  canvas.className = "weapon-fx-layer";
  canvas.setAttribute("aria-hidden", "true");
  host.append(canvas);
  const ctx = canvas.getContext("2d")!;

  let width = 1;
  let height = 1;
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener("resize", resize);

  const unitPos = (rt: LegacyRuntimeState, screen: WideScreen, id: number): { x: number; y: number } => {
    const e = rt.denseState;
    const col = (e[UNIT_X + id] ?? 0) + (e[UNIT_OFFSET_X + id] ?? 0) / 22;
    const row = (e[UNIT_Y + id] ?? 0) + (e[UNIT_OFFSET_Y + id] ?? 0) / 16;
    const p = screen.tileToCss(col + 0.5, row + 0.5);
    return p;
  };

  function draw(rt: LegacyRuntimeState, screen: WideScreen): void {
    ctx.clearRect(0, 0, width, height);
    if (rt.game.loopMode !== 1 || !rt.activeMap) return;

    const now = performance.now();
    const tick = rt.game.missionFrame ?? 0;
    const e = rt.denseState;
    const t = now * 0.005;

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // 1. Dropped weapons on the ground
    for (const drop of customWeaponEffects.droppedWeapons) {
      const p = screen.tileToCss(drop.x + 0.5, drop.y + 0.5);
      if (p.x < -30 || p.x > width + 30 || p.y < -30 || p.y > height + 30) continue;
      const pulse = 0.5 + 0.5 * Math.sin(t * 1.4 + drop.id);
      const isCustom = drop.customWeapon !== null;

      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y + 4, 10 + pulse * 3, 0, Math.PI * 2);
      ctx.strokeStyle = isCustom ? `rgba(251, 191, 36, ${0.55 + pulse * 0.35})` : `rgba(229, 231, 235, ${0.4 + pulse * 0.25})`;
      ctx.lineWidth = isCustom ? 2.2 : 1.5;
      ctx.stroke();

      ctx.fillStyle = isCustom ? "rgba(120, 53, 15, 0.55)" : "rgba(30, 30, 30, 0.45)";
      ctx.fill();

      const wIcon = drop.customWeapon ? (ICON_EMOJI[drop.customWeapon.icon] ?? "⚔") : (drop.slot === "ranged" ? "🔱" : "🏏");
      ctx.font = "14px system-ui, sans-serif";
      ctx.fillText(wIcon, p.x, p.y + 3);

      if (drop.customWeapon && drop.customWeapon.effects.length > 0) {
        const fx = EFFECT_META[drop.customWeapon.effects[0]!.id].emoji;
        ctx.font = "10px system-ui, sans-serif";
        ctx.fillText(fx, p.x + 8, p.y - 6 - pulse * 2);
      }
      ctx.restore();
    }

    // 2. Elemental weapon effect sprite on every unit holding a forged custom weapon
    for (const [id, weapon] of customWeaponEffects.getEquippedEntries()) {
      if ((e[UNIT_HP + id] ?? 0) <= 0) continue;
      if (weapon.effects.length === 0) continue;
      const p = unitPos(rt, screen, id);
      if (p.x < -30 || p.x > width + 30 || p.y < -30 || p.y > height + 30) continue;

      const fx = weapon.effects[0]!;
      const meta = EFFECT_META[fx.id];
      const bob = Math.sin(t * 2 + id) * 2;

      ctx.save();
      // Subtle elemental glow near the unit's held weapon side
      const gx = p.x + 11;
      const gy = p.y - 4 + bob;
      const grad = ctx.createRadialGradient(gx, gy, 1, gx, gy, 10);
      grad.addColorStop(0, `${meta.color}cc`);
      grad.addColorStop(1, `${meta.color}00`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(gx, gy, 10, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = "12px system-ui, sans-serif";
      ctx.fillText(meta.emoji, gx, gy);
      ctx.restore();
    }

    // 3. Continuous animated status sprites over affected enemies
    for (const [id, st] of customWeaponEffects.getStatusEntries()) {
      if ((e[UNIT_HP + id] ?? 0) <= 0) continue;
      const p = unitPos(rt, screen, id);
      if (p.x < -30 || p.x > width + 30 || p.y < -30 || p.y > height + 30) continue;

      // Flame DoT sprite (flickering fire + rising embers)
      if (tick < st.flameUntil) {
        const flicker = Math.sin(t * 5 + id) * 2;
        ctx.save();
        const grad = ctx.createRadialGradient(p.x, p.y - 6, 2, p.x, p.y - 6, 16);
        grad.addColorStop(0, "rgba(255, 190, 60, 0.7)");
        grad.addColorStop(0.6, "rgba(249, 115, 22, 0.35)");
        grad.addColorStop(1, "rgba(239, 68, 68, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y - 6, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = "16px system-ui, sans-serif";
        ctx.fillText("🔥", p.x + flicker * 0.6, p.y - 12 - Math.abs(flicker));
        // Rising ember spark
        const emberY = p.y - 10 - ((now * 0.04 + id * 17) % 18);
        ctx.fillStyle = "#fde047";
        ctx.beginPath();
        ctx.arc(p.x + Math.sin(t * 3 + id) * 6, emberY, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Stun orbiting bolts above head
      if (tick < st.stunUntil) {
        const ox = Math.cos(t * 3.5 + id) * 8;
        ctx.save();
        ctx.font = "14px system-ui, sans-serif";
        ctx.fillText("⚡", p.x + ox, p.y - 20);
        ctx.restore();
      }

      // Frost crystal aura
      if (tick < st.frostUntil) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(p.x, p.y, 13, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(56, 189, 248, 0.75)";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.font = "12px system-ui, sans-serif";
        ctx.fillText("❄", p.x - 10, p.y - 12);
        ctx.restore();
      }

      // Poison bubbling droplets
      if (tick < st.poisonUntil) {
        const rise = (now * 0.03 + id * 13) % 14;
        ctx.save();
        ctx.font = "12px system-ui, sans-serif";
        ctx.fillText("☠", p.x, p.y - 14 - rise * 0.35);
        ctx.fillStyle = "rgba(74, 222, 128, 0.85)";
        ctx.beginPath();
        ctx.arc(p.x - 5 + Math.sin(t * 2 + id) * 4, p.y - 4 - rise, 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // 4. One-shot hit/pickup burst sprites
    for (let i = customWeaponEffects.bursts.length - 1; i >= 0; i -= 1) {
      const b = customWeaponEffects.bursts[i]!;
      const age = now - b.createdAt;
      if (age >= BURST_LIFETIME_MS) {
        customWeaponEffects.bursts.splice(i, 1);
        continue;
      }
      if ((e[UNIT_HP + b.unitId] ?? 0) <= 0) continue;
      const p = unitPos(rt, screen, b.unitId);
      const frac = age / BURST_LIFETIME_MS;
      ctx.save();
      ctx.globalAlpha = 1 - frac;
      ctx.font = `${15 + frac * 6}px system-ui, sans-serif`;
      ctx.fillText(BURST_EMOJI[b.kind] ?? "✨", p.x, p.y - 14 - frac * 18);
      ctx.restore();
    }
  }

  return { draw };
}
