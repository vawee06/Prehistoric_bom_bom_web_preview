/**
 * Fast world-space canvas overlay for:
 * 1. Elemental weapon effect sprites on units carrying forged custom weapons.
 * 2. Continuous animated status sprites on affected enemies (Flame burn, Stun bolts, Frost aura, Poison bubbles).
 * 3. Target-tracking thrown projectiles (curves straight into the live target).
 * 4. One-shot hit/pickup burst popups (Crit, Lifesteal, Pickup).
 * 5. Resource depletion regrowth timers.
 *
 * Performance optimizations for mobile & Android WebView:
 * - Pre-renders emoji glyphs once into tiny offscreen canvases and stamps them with drawImage()
 *   instead of calling fillText(emoji) every frame (eliminates enemy-attack frame drops).
 * - Uses DPR=1 and flat alpha glow circles instead of per-frame createRadialGradient().
 * - Short-circuits immediately when idle so it does zero canvas work between fights.
 */

import type { LegacyRuntimeState } from "../core/LegacyRuntimeState";
import type { WideScreen } from "../WideScreen";
import { UNIT_HP, UNIT_OFFSET_X, UNIT_OFFSET_Y, UNIT_X, UNIT_Y } from "../core/DenseLayout";
import { EFFECT_META } from "../editor/CustomWeapon";
import { customWeaponEffects } from "../sim/tribe/CustomWeaponEffects";
import { resourceRegen } from "../sim/tribe/ResourceRegen";

const BURST_LIFETIME_MS = 600;

const BURST_EMOJI: Record<string, string> = {
  flame: "🔥",
  stun: "⚡",
  frost: "❄",
  poison: "☠",
  lifesteal: "💚",
  crit: "💥",
  pickup: "✨",
};

const spriteCache = new Map<string, HTMLCanvasElement>();

function getEmojiSprite(emoji: string, size: number): HTMLCanvasElement {
  const key = `${emoji}:${size}`;
  let cached = spriteCache.get(key);
  if (cached) return cached;
  const pad = 4;
  const dim = size + pad * 2;
  cached = document.createElement("canvas");
  cached.width = dim;
  cached.height = dim;
  const c = cached.getContext("2d")!;
  c.font = `${size}px system-ui, sans-serif`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(emoji, dim / 2, dim / 2);
  spriteCache.set(key, cached);
  return cached;
}

export function attachWeaponFxLayer(host: HTMLElement): { draw(rt: LegacyRuntimeState, screen: WideScreen): void } {
  const canvas = document.createElement("canvas");
  canvas.className = "weapon-fx-layer";
  canvas.setAttribute("aria-hidden", "true");
  host.append(canvas);
  const ctx = canvas.getContext("2d")!;

  let width = 1;
  let height = 1;
  let wasDirty = false;
  const resize = () => {
    // Keep overlay at DPR=1 for smooth 60fps during large battles on mobile/Android WebView.
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    canvas.width = width;
    canvas.height = height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    wasDirty = false;
  };
  resize();
  window.addEventListener("resize", resize);

  const drawEmoji = (emoji: string, size: number, x: number, y: number) => {
    const spr = getEmojiSprite(emoji, size);
    ctx.drawImage(spr, x - spr.width / 2, y - spr.height / 2);
  };

  const unitPos = (rt: LegacyRuntimeState, screen: WideScreen, id: number): { x: number; y: number } => {
    const e = rt.denseState;
    const col = (e[UNIT_X + id] ?? 0) + (e[UNIT_OFFSET_X + id] ?? 0) / 22;
    const row = (e[UNIT_Y + id] ?? 0) + (e[UNIT_OFFSET_Y + id] ?? 0) / 16;
    return screen.tileToCss(col + 0.5, row + 0.5);
  };

  function draw(rt: LegacyRuntimeState, screen: WideScreen): void {
    const onMap = rt.game.loopMode === 1 && Boolean(rt.activeMap);
    const coolingList = onMap ? Array.from(resourceRegen.getCoolingNodes()) : [];
    const customOn = onMap && rt.customWeaponsEnabled !== false;
    const hasEquipped = customOn && customWeaponEffects.getEquippedEntries().next().done === false;
    const hasStatuses = customOn && customWeaponEffects.getStatusEntries().next().done === false;
    const hasWork =
      onMap &&
      (coolingList.length > 0 ||
        hasEquipped ||
        hasStatuses ||
        customWeaponEffects.projectiles.length > 0 ||
        customWeaponEffects.bursts.length > 0);

    if (!hasWork) {
      if (wasDirty) {
        ctx.clearRect(0, 0, width, height);
        wasDirty = false;
      }
      return;
    }

    ctx.clearRect(0, 0, width, height);
    wasDirty = true;

    const now = performance.now();
    const tick = rt.game.missionFrame ?? 0;
    const e = rt.denseState;
    const t = now * 0.005;

    // 0. Depleted resource nodes cooling down / regenerating
    if (coolingList.length > 0) {
      ctx.font = "bold 9px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const node of coolingList) {
        const p = screen.tileToCss(node.x + 0.5, node.y + 0.5);
        if (p.x < -30 || p.x > width + 30 || p.y < -30 || p.y > height + 30) continue;
        const secs = Math.max(1, Math.ceil((node.readyAtTick - tick) / 8));
        ctx.beginPath();
        ctx.arc(p.x, p.y + 2, 10, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(24, 34, 24, 0.62)";
        ctx.fill();
        ctx.strokeStyle = "rgba(134, 239, 172, 0.72)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = "#dcfce7";
        ctx.fillText(`⏳${secs}s`, p.x, p.y + 2);
      }
    }

    // 1. Elemental weapon effect sprite on units holding a forged custom weapon
    if (customOn) {
      for (const [id, weapon] of customWeaponEffects.getEquippedEntries()) {
        if ((e[UNIT_HP + id] ?? 0) <= 0 || weapon.effects.length === 0) continue;
        const p = unitPos(rt, screen, id);
        if (p.x < -30 || p.x > width + 30 || p.y < -30 || p.y > height + 30) continue;

        const meta = EFFECT_META[weapon.effects[0]!.id];
        const gx = p.x + 11;
        const gy = p.y - 4 + Math.sin(t * 2 + id) * 2;
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = meta.color;
        ctx.beginPath();
        ctx.arc(gx, gy, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        drawEmoji(meta.emoji, 12, gx, gy);
      }

      // 2. Continuous animated status sprites over affected enemies
      for (const [id, st] of customWeaponEffects.getStatusEntries()) {
        if ((e[UNIT_HP + id] ?? 0) <= 0) continue;
        const p = unitPos(rt, screen, id);
        if (p.x < -30 || p.x > width + 30 || p.y < -30 || p.y > height + 30) continue;

        if (tick < st.flameUntil) {
          const flicker = Math.sin(t * 5 + id) * 2;
          ctx.globalAlpha = 0.3;
          ctx.fillStyle = "#fb923c";
          ctx.beginPath();
          ctx.arc(p.x, p.y - 6, 12, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
          drawEmoji("🔥", 15, p.x + flicker * 0.5, p.y - 12 - Math.abs(flicker));
          const emberY = p.y - 10 - ((now * 0.04 + id * 17) % 16);
          ctx.fillStyle = "#fde047";
          ctx.beginPath();
          ctx.arc(p.x + Math.sin(t * 3 + id) * 5, emberY, 1.8, 0, Math.PI * 2);
          ctx.fill();
        }

        if (tick < st.stunUntil) {
          drawEmoji("⚡", 14, p.x + Math.cos(t * 3.5 + id) * 8, p.y - 20);
        }

        if (tick < st.frostUntil) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 12, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(56, 189, 248, 0.78)";
          ctx.lineWidth = 2;
          ctx.stroke();
          drawEmoji("❄", 12, p.x - 10, p.y - 12);
        }

        if (tick < st.poisonUntil) {
          const rise = (now * 0.03 + id * 13) % 14;
          drawEmoji("☠", 12, p.x, p.y - 14 - rise * 0.3);
          ctx.fillStyle = "rgba(74, 222, 128, 0.85)";
          ctx.beginPath();
          ctx.arc(p.x - 5 + Math.sin(t * 2 + id) * 4, p.y - 4 - rise, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 3. Target-tracking thrown projectiles (cached sprites + single trail line)
    for (let i = customWeaponEffects.projectiles.length - 1; i >= 0; i -= 1) {
      const proj = customWeaponEffects.projectiles[i]!;
      const frac = (now - proj.createdAt) / proj.durationMs;

      if (proj.targetId > 0 && (e[UNIT_HP + proj.targetId] ?? 0) > 0) {
        proj.lastTargetCol = (e[UNIT_X + proj.targetId] ?? 0) + (e[UNIT_OFFSET_X + proj.targetId] ?? 0) / 22;
        proj.lastTargetRow = (e[UNIT_Y + proj.targetId] ?? 0) + (e[UNIT_OFFSET_Y + proj.targetId] ?? 0) / 16;
      }

      const start = screen.tileToCss(proj.fromCol + 0.5, proj.fromRow + 0.5);
      const end = screen.tileToCss(proj.lastTargetCol + 0.5, proj.lastTargetRow + 0.5);

      if (frac >= 1) {
        ctx.globalAlpha = 0.8;
        ctx.fillStyle = proj.fxColor;
        ctx.beginPath();
        ctx.arc(end.x, end.y - 4, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        customWeaponEffects.projectiles.splice(i, 1);
        continue;
      }

      const arcHeight = Math.min(34, Math.max(12, Math.hypot(end.x - start.x, end.y - start.y) * 0.24));
      const x = start.x + (end.x - start.x) * frac;
      const y = start.y + (end.y - start.y) * frac - Math.sin(frac * Math.PI) * arcHeight;
      const prevF = Math.max(0, frac - 0.14);
      const px = start.x + (end.x - start.x) * prevF;
      const py = start.y + (end.y - start.y) * prevF - Math.sin(prevF * Math.PI) * arcHeight;

      ctx.strokeStyle = proj.fxColor;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.globalAlpha = 1;

      const angle = Math.atan2(end.y - start.y - Math.cos(frac * Math.PI) * Math.PI * arcHeight, end.x - start.x);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      drawEmoji(proj.icon, 14, 0, 0);
      if (proj.fxEmoji) drawEmoji(proj.fxEmoji, 10, -6, -4);
      ctx.restore();
    }

    // 4. One-shot hit bursts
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
      ctx.globalAlpha = 1 - frac;
      drawEmoji(BURST_EMOJI[b.kind] ?? "✨", 15, p.x, p.y - 14 - frac * 16);
      ctx.globalAlpha = 1;
    }
  }

  return { draw };
}
