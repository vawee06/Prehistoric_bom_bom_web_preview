/**
 * Full-screen/modal Villager Roster & Job Manager.
 * Shows every living villager on your team with all live stats, filter chips,
 * direct job assignment (Builder, Gatherer, Chef, Smith, Healer, DJ, Warrior, Scout, Idle),
 * and a quick camera focus button.
 */

import type { LegacyRuntimeState } from "../core/LegacyRuntimeState";
import {
  UNIT_AGE,
  UNIT_BUILD_SKILL,
  UNIT_ENERGY,
  UNIT_FOOD,
  UNIT_GATHER_SKILL,
  UNIT_GENDER,
  UNIT_HAPPINESS,
  UNIT_HP,
  UNIT_MAX_HP,
  UNIT_MELEE_SKILL,
  UNIT_RANGED_SKILL,
  UNIT_SCOUT_SKILL,
  UNIT_SORCERY_SKILL,
  UNIT_X,
  UNIT_Y,
} from "../core/DenseLayout";
import { JOB_DEFS, villagerJobs, type VillagerJobId } from "../sim/tribe/VillagerJobs";
import { customWeaponEffects } from "../sim/tribe/CustomWeaponEffects";
import { EFFECT_META } from "../editor/CustomWeapon";

export function openVillagerRosterModal(
  app: HTMLElement,
  rt: LegacyRuntimeState,
  onClose: () => void,
): () => void {
  const backdrop = document.createElement("div");
  backdrop.className = "pt-modal-backdrop";
  const panel = document.createElement("div");
  panel.className = "pt-modal roster-modal";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Villagers & Jobs");
  backdrop.append(panel);
  app.append(backdrop);

  let filter: "all" | VillagerJobId = "all";
  let notice = "";
  let refreshTimer = 0;

  const team: 0 | 1 = rt.multiplayerActive ? rt.multiplayerTeam : 0;
  const startId = team === 0 ? 1 : 51;
  const endId = team === 0 ? 50 : 100;

  const focusVillager = (id: number) => {
    const e = rt.denseState;
    const vx = e[UNIT_X + id] ?? 0;
    const vy = e[UNIT_Y + id] ?? 0;
    const g = rt.game;
    g.cameraColumn = Math.max(0, Math.min(g.mapWidth - g.viewColumns, vx - Math.floor(g.viewColumns / 2)));
    g.cameraRow = Math.max(0, Math.min(g.mapHeight - g.viewRows, vy - Math.floor(g.viewRows / 2)));
    g.selectedId = id;
    g.kByte = id;
    g.selectionGroup = -1;
    g.barMode = 1;
    g.selectionFlags[4] = true;
    g.AFlag = true;
    rt.runSelectionFlagsRefresh(true, false, false, false);
    close();
  };

  function collectVillagers() {
    const e = rt.denseState;
    const out: {
      id: number;
      name: string;
      age: number;
      gender: number;
      hp: number;
      maxHp: number;
      happy: number;
      food: number;
      energy: number;
      melee: number;
      ranged: number;
      scout: number;
      gather: number;
      build: number;
      sorcery: number;
      job: VillagerJobId;
    }[] = [];

    for (let id = startId; id <= endId; id += 1) {
      const hp = e[UNIT_HP + id] ?? 0;
      if (hp <= 0) continue;
      const rawName = rt.unitNames[id];
      const name = rawName && rawName.trim() ? rawName.trim() : `Villager #${id}`;
      out.push({
        id,
        name,
        age: e[UNIT_AGE + id] ?? 0,
        gender: e[UNIT_GENDER + id] ?? 0,
        hp,
        maxHp: Math.max(1, e[UNIT_MAX_HP + id] ?? hp),
        happy: e[UNIT_HAPPINESS + id] ?? 0,
        food: e[UNIT_FOOD + id] ?? 0,
        energy: e[UNIT_ENERGY + id] ?? 0,
        melee: e[UNIT_MELEE_SKILL + id] ?? 0,
        ranged: e[UNIT_RANGED_SKILL + id] ?? 0,
        scout: e[UNIT_SCOUT_SKILL + id] ?? 0,
        gather: e[UNIT_GATHER_SKILL + id] ?? 0,
        build: e[UNIT_BUILD_SKILL + id] ?? 0,
        sorcery: e[UNIT_SORCERY_SKILL + id] ?? 0,
        job: villagerJobs.detectJob(rt, id),
      });
    }
    return out;
  }

  function render(): void {
    panel.replaceChildren();
    const all = collectVillagers();
    const filtered = filter === "all" ? all : all.filter((v) => v.job === filter);

    const head = document.createElement("div");
    head.className = "pt-modal-head";
    const title = document.createElement("h2");
    title.textContent = `👥 Villagers (${all.length})`;
    const headRight = document.createElement("div");
    headRight.className = "vr-head-right";
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "me-btn vr-refresh-btn";
    refreshBtn.textContent = "↻ Refresh";
    refreshBtn.addEventListener("click", render);
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "me-btn me-sm-btn";
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", close);
    headRight.append(refreshBtn, closeBtn);
    head.append(title, headRight);
    panel.append(head);

    if (notice) {
      const note = document.createElement("p");
      note.className = "pt-modal-status";
      note.textContent = notice;
      panel.append(note);
    }

    // Filter chips
    const filters = document.createElement("div");
    filters.className = "vr-filters";
    const makeChip = (key: "all" | VillagerJobId, label: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `vr-chip${filter === key ? " is-active" : ""}`;
      b.textContent = label;
      b.addEventListener("click", () => {
        filter = key;
        render();
      });
      return b;
    };
    filters.append(makeChip("all", `All (${all.length})`));
    for (const def of JOB_DEFS) {
      const cnt = all.filter((v) => v.job === def.id).length;
      if (cnt > 0 || def.id === "dj" || def.id === "chef" || def.id === "builder") {
        filters.append(makeChip(def.id, `${def.emoji} ${def.label} (${cnt})`));
      }
    }
    panel.append(filters);

    // Villager cards list
    const list = document.createElement("div");
    list.className = "vr-list";
    if (filtered.length === 0) {
      const empty = document.createElement("p");
      empty.className = "vr-empty";
      empty.textContent = "No villagers match this filter.";
      list.append(empty);
    } else {
      for (const v of filtered) {
        const card = document.createElement("div");
        card.className = "vr-card";
        card.style.cursor = "pointer";
        card.title = `Click to jump to & select ${v.name}`;
        card.addEventListener("click", (ev) => {
          if (ev.target instanceof Element && ev.target.closest("select, button")) return;
          focusVillager(v.id);
        });

        const top = document.createElement("div");
        top.className = "vr-card-top";
        const nameWrap = document.createElement("div");
        nameWrap.className = "vr-name-wrap";
        const nameEl = document.createElement("strong");
        nameEl.textContent = `${v.gender === 1 ? "♀" : "♂"} ${v.name}`;
        const ageEl = document.createElement("span");
        ageEl.className = "vr-age";
        ageEl.textContent = `Age ${v.age}${v.age < 12 ? " (Kid)" : ""}`;
        nameWrap.append(nameEl, ageEl);

        const controls = document.createElement("div");
        controls.className = "vr-controls";
        const select = document.createElement("select");
        select.className = "vr-job-select";
        select.setAttribute("aria-label", `Job for ${v.name}`);
        for (const def of JOB_DEFS) {
          const opt = document.createElement("option");
          opt.value = def.id;
          opt.textContent = `${def.emoji} ${def.label}`;
          opt.selected = v.job === def.id;
          select.append(opt);
        }
        select.addEventListener("change", () => {
          notice = `${v.name}: ${villagerJobs.assignJob(rt, v.id, select.value as VillagerJobId)}`;
          render();
        });

        const focusBtn = document.createElement("button");
        focusBtn.type = "button";
        focusBtn.className = "me-btn vr-focus-btn";
        focusBtn.title = "Focus camera on villager";
        focusBtn.textContent = "🎯";
        focusBtn.addEventListener("click", () => focusVillager(v.id));

        controls.append(select, focusBtn);
        top.append(nameWrap, controls);

        const hpPct = Math.max(0, Math.min(100, Math.round((v.hp / v.maxHp) * 100)));
        const hpBar = document.createElement("div");
        hpBar.className = "vr-hp-row";
        hpBar.innerHTML = `<span class="vr-hp-lbl">HP ${v.hp}/${v.maxHp}</span><div class="vr-hp-track"><div class="vr-hp-fill" style="width:${hpPct}%;background:${hpPct > 60 ? "#22c55e" : hpPct > 30 ? "#facc15" : "#ef4444"}"></div></div>`;

        const stats = document.createElement("div");
        stats.className = "vr-stats";
        const eq = customWeaponEffects.getEquippedWeapon(v.id);
        const eqHtml = eq
          ? `<span class="vr-weapon-chip">${eq.slot === "ranged" ? "🔱" : "🏏"}${eq.effects.map((fx) => EFFECT_META[fx.id].emoji).join("")} ${eq.name}</span>`
          : "";
        stats.innerHTML =
          `<span>😊 ${v.happy}</span>` +
          `<span>🍖 ${v.food}</span>` +
          `<span>⚡ ${v.energy}</span>` +
          `<span>⚔ ${v.melee}</span>` +
          `<span>🏹 ${v.ranged}</span>` +
          `<span>🧭 ${v.scout}</span>` +
          `<span>🌾 ${v.gather}</span>` +
          `<span>🔨 ${v.build}</span>` +
          `<span>✨ ${v.sorcery}</span>` +
          eqHtml;

        card.append(top, hpBar, stats);
        list.append(card);
      }
    }
    panel.append(list);
  }

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    window.clearInterval(refreshTimer);
    backdrop.remove();
    onClose();
  };

  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  render();
  return close;
}
