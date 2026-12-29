/**
 * Lightweight atmospheric weather overlay (Clear / Rain / Storm).
 * Drawn on a pointer-events:none canvas above the map and below the HUD.
 */

export type WeatherMode = "clear" | "rain" | "storm";

const STORAGE_KEY = "pt.weather";
const MODES: readonly WeatherMode[] = ["clear", "rain", "storm"];

const readMode = (): WeatherMode => {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === "rain" || v === "storm" ? v : "clear";
  } catch {
    return "clear";
  }
};

const writeMode = (mode: WeatherMode): void => {
  try { localStorage.setItem(STORAGE_KEY, mode); } catch { /* ignore */ }
};

interface Drop {
  x: number;
  y: number;
  len: number;
  speed: number;
  alpha: number;
}

interface Ripple {
  x: number;
  y: number;
  r: number;
  maxR: number;
  alpha: number;
}

export interface WeatherController {
  readonly mode: WeatherMode;
  setMode(next: WeatherMode): void;
  cycle(): WeatherMode;
  setVisible(visible: boolean): void;
}

export function attachWeather(host: HTMLElement): WeatherController {
  const canvas = document.createElement("canvas");
  canvas.className = "weather-layer";
  canvas.setAttribute("aria-hidden", "true");
  host.append(canvas);
  const ctx = canvas.getContext("2d")!;

  let mode: WeatherMode = readMode();
  let visible = false;
  let raf = 0;
  let lastTime = 0;
  let width = 1;
  let height = 1;
  let flashAlpha = 0;
  let nextLightning = 4 + Math.random() * 6;
  const drops: Drop[] = [];
  const ripples: Ripple[] = [];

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

  const seedDrops = () => {
    drops.length = 0;
    const count = mode === "storm" ? 150 : mode === "rain" ? 85 : 0;
    for (let i = 0; i < count; i += 1) {
      drops.push({
        x: Math.random() * (width + 160) - 80,
        y: Math.random() * height,
        len: mode === "storm" ? 16 + Math.random() * 14 : 11 + Math.random() * 9,
        speed: mode === "storm" ? 560 + Math.random() * 240 : 380 + Math.random() * 160,
        alpha: mode === "storm" ? 0.3 + Math.random() * 0.25 : 0.22 + Math.random() * 0.2,
      });
    }
    ripples.length = 0;
  };

  const stop = () => {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    ctx.clearRect(0, 0, width, height);
    canvas.hidden = true;
  };

  const tick = (now: number) => {
    raf = 0;
    if (!visible || mode === "clear") {
      stop();
      return;
    }
    const dt = Math.max(0.001, Math.min(0.05, (now - lastTime) / 1000));
    lastTime = now;

    ctx.clearRect(0, 0, width, height);

    // Atmospheric tint
    ctx.fillStyle = mode === "storm" ? "rgba(14, 22, 34, 0.24)" : "rgba(24, 36, 48, 0.12)";
    ctx.fillRect(0, 0, width, height);

    // Wind slant
    const wind = mode === "storm" ? -180 : -95;
    ctx.lineWidth = mode === "storm" ? 1.5 : 1.15;
    ctx.lineCap = "round";

    for (const d of drops) {
      const dx = (wind / d.speed) * d.len;
      ctx.strokeStyle = `rgba(195, 222, 245, ${d.alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x + dx, d.y + d.len);
      ctx.stroke();

      d.x += wind * dt;
      d.y += d.speed * dt;
      if (d.y > height + 20 || d.x < -100) {
        if (ripples.length < (mode === "storm" ? 28 : 14) && Math.random() < 0.35) {
          ripples.push({
            x: Math.random() * width,
            y: 60 + Math.random() * (height - 120),
            r: 1.5,
            maxR: mode === "storm" ? 10 + Math.random() * 6 : 7 + Math.random() * 4,
            alpha: 0.32,
          });
        }
        d.x = Math.random() * (width + 180);
        d.y = -20 - Math.random() * 80;
      }
    }

    // Subtle raindrop splash ripples
    for (let i = ripples.length - 1; i >= 0; i -= 1) {
      const r = ripples[i]!;
      r.r += 24 * dt;
      r.alpha -= 0.75 * dt;
      if (r.alpha <= 0 || r.r >= r.maxR) {
        ripples.splice(i, 1);
        continue;
      }
      ctx.strokeStyle = `rgba(210, 232, 250, ${r.alpha.toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, r.r, r.r * 0.45, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Occasional lightning flash in storm mode
    if (mode === "storm") {
      nextLightning -= dt;
      if (nextLightning <= 0) {
        flashAlpha = 0.28 + Math.random() * 0.16;
        nextLightning = 5 + Math.random() * 9;
      }
      if (flashAlpha > 0) {
        ctx.fillStyle = `rgba(235, 244, 255, ${flashAlpha.toFixed(3)})`;
        ctx.fillRect(0, 0, width, height);
        flashAlpha = Math.max(0, flashAlpha - 1.1 * dt);
      }
    }

    raf = requestAnimationFrame(tick);
  };

  const sync = () => {
    if (visible && mode !== "clear") {
      canvas.hidden = false;
      seedDrops();
      if (!raf) {
        lastTime = performance.now();
        raf = requestAnimationFrame(tick);
      }
    } else {
      stop();
    }
  };

  return {
    get mode() { return mode; },
    setMode(next: WeatherMode) {
      if (mode === next) return;
      mode = next;
      writeMode(mode);
      sync();
    },
    cycle() {
      const next = MODES[(MODES.indexOf(mode) + 1) % MODES.length]!;
      mode = next;
      writeMode(mode);
      sync();
      return next;
    },
    setVisible(next: boolean) {
      if (visible === next) return;
      visible = next;
      sync();
    },
  };
}
