/**
 * Full-screen pre-game Weapon Forge UI.
 * Lets players create custom weapons with villager stat bonuses and on-hit effects
 * (Stun, Flame, Frost, Poison, Lifesteal, Crit), enable them for their tribe,
 * and export/import the weapon setup as JSON.
 */

import {
  ALL_EFFECT_IDS,
  createWeaponId,
  downloadWeaponSetup,
  EFFECT_META,
  loadCustomWeapons,
  parseWeaponSetupJson,
  saveCustomWeapons,
  type CustomWeapon,
  type WeaponEffectId,
  type WeaponIcon,
  type WeaponSlot,
  type WeaponStatBonuses,
} from "./CustomWeapon";

const ICON_EMOJI: Record<WeaponIcon, string> = {
  club: "🏏",
  spear: "🔱",
  axe: "🪓",
  bow: "🏹",
};

const STAT_FIELDS: readonly {
  key: keyof WeaponStatBonuses;
  label: string;
  min: number;
  max: number;
  prefix: string;
}[] = [
  { key: "bonusHp", label: "Villager HP", min: 0, max: 60, prefix: "+" },
  { key: "bonusAttack", label: "Attack Damage", min: 0, max: 15, prefix: "+" },
  { key: "bonusMelee", label: "Melee Skill", min: 0, max: 10, prefix: "+" },
  { key: "bonusRanged", label: "Ranged Skill", min: 0, max: 10, prefix: "+" },
  { key: "bonusScout", label: "Scout Skill", min: 0, max: 10, prefix: "+" },
  { key: "bonusSpeed", label: "Move Speed", min: 0, max: 3, prefix: "+" },
];

export interface WeaponForgeCallbacks {
  onClose(): void;
}

export function openWeaponForge(app: HTMLElement, callbacks: WeaponForgeCallbacks): () => void {
  const root = document.createElement("div");
  root.className = "weapon-forge";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "Weapon Forge");
  app.append(root);

  let weapons: CustomWeapon[] = loadCustomWeapons();
  let selectedId: string = weapons[0]?.id ?? "";
  let toastTimer = 0;

  const toastEl = document.createElement("div");
  toastEl.className = "wf-toast";
  toastEl.hidden = true;

  const showToast = (msg: string, isError = false) => {
    window.clearTimeout(toastTimer);
    toastEl.textContent = msg;
    toastEl.classList.toggle("is-error", isError);
    toastEl.hidden = false;
    toastTimer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, 2600);
  };

  const selected = (): CustomWeapon | null =>
    weapons.find((w) => w.id === selectedId) ?? weapons[0] ?? null;

  const persist = () => saveCustomWeapons(weapons);

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "application/json,.json";
  fileInput.hidden = true;
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = parseWeaponSetupJson(String(reader.result ?? ""));
        weapons = imported;
        selectedId = weapons[0]?.id ?? "";
        persist();
        render();
        showToast(`Imported ${imported.length} weapon${imported.length === 1 ? "" : "s"}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to import JSON", true);
      }
    };
    reader.readAsText(file);
    fileInput.value = "";
  });

  const makeBtn = (cls: string, label: string, onClick: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  };

  const header = document.createElement("div");
  header.className = "wf-header";
  const title = document.createElement("h2");
  title.className = "wf-title";
  title.textContent = "⚒ Weapon Forge";
  const headerActions = document.createElement("div");
  headerActions.className = "wf-header-actions";
  headerActions.append(
    makeBtn("me-btn wf-export-btn", "Export JSON", () => {
      downloadWeaponSetup(weapons);
      showToast("Exported custom-weapons.json");
    }),
    makeBtn("me-btn wf-import-btn", "Import JSON", () => fileInput.click()),
    makeBtn("me-btn wf-save-btn", "Save & Done", () => {
      persist();
      showToast("Weapon setup saved");
      close();
    }),
    makeBtn("me-btn me-sm-btn", "✕", () => close()),
  );
  header.append(title, headerActions);

  const body = document.createElement("div");
  body.className = "wf-body";

  const sidebar = document.createElement("aside");
  sidebar.className = "wf-sidebar";

  const editor = document.createElement("section");
  editor.className = "wf-editor";

  body.append(sidebar, editor);
  root.append(header, body, toastEl, fileInput);

  function renderSidebar(): void {
    sidebar.replaceChildren();
    const listHead = document.createElement("div");
    listHead.className = "wf-list-head";
    const count = document.createElement("span");
    const activeCount = weapons.filter((w) => w.enabled).length;
    count.textContent = `Weapons (${activeCount}/${weapons.length} active)`;
    listHead.append(
      count,
      makeBtn("me-btn wf-new-btn", "+ New", () => {
        const w: CustomWeapon = {
          id: createWeaponId(),
          name: `Weapon ${weapons.length + 1}`,
          slot: "melee",
          icon: "axe",
          stats: {
            bonusHp: 10,
            bonusAttack: 2,
            bonusMelee: 2,
            bonusRanged: 0,
            bonusScout: 0,
            bonusSpeed: 0,
          },
          effects: [],
          enabled: true,
        };
        weapons.push(w);
        selectedId = w.id;
        persist();
        render();
      }),
    );
    sidebar.append(listHead);

    const list = document.createElement("div");
    list.className = "wf-list";
    for (const w of weapons) {
      const card = document.createElement("div");
      card.className = `wf-item${w.id === selectedId ? " is-selected" : ""}${w.enabled ? " is-enabled" : ""}`;
      card.addEventListener("click", () => {
        selectedId = w.id;
        render();
      });

      const top = document.createElement("div");
      top.className = "wf-item-top";
      const icon = document.createElement("span");
      icon.className = "wf-item-icon";
      icon.textContent = ICON_EMOJI[w.icon];
      const name = document.createElement("span");
      name.className = "wf-item-name";
      name.textContent = w.name;
      const toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.checked = w.enabled;
      toggle.title = "Equip on villagers when game starts";
      toggle.addEventListener("click", (e) => e.stopPropagation());
      toggle.addEventListener("change", () => {
        w.enabled = toggle.checked;
        persist();
        renderSidebar();
        renderSummary();
      });
      top.append(icon, name, toggle);

      const meta = document.createElement("div");
      meta.className = "wf-item-meta";
      meta.textContent = w.slot.toUpperCase();
      for (const eff of w.effects) {
        const chip = document.createElement("span");
        chip.className = "wf-chip";
        chip.style.borderColor = EFFECT_META[eff.id].color;
        chip.textContent = `${EFFECT_META[eff.id].emoji} ${EFFECT_META[eff.id].label}`;
        meta.append(chip);
      }

      card.append(top, meta);
      list.append(card);
    }
    sidebar.append(list);

    const hint = document.createElement("p");
    hint.className = "wf-hint";
    hint.textContent = "Checked weapons are equipped on matching villagers at match start with all stat bonuses & on-hit effects.";
    sidebar.append(hint);
  }

  let summaryEl: HTMLElement | null = null;

  function renderSummary(): void {
    if (!summaryEl) return;
    const w = selected();
    if (!w) {
      summaryEl.textContent = "";
      return;
    }
    const statParts: string[] = [];
    if (w.stats.bonusHp > 0) statParts.push(`HP +${w.stats.bonusHp}`);
    if (w.stats.bonusAttack > 0) statParts.push(`ATK +${w.stats.bonusAttack}`);
    if (w.stats.bonusMelee > 0) statParts.push(`Melee +${w.stats.bonusMelee}`);
    if (w.stats.bonusRanged > 0) statParts.push(`Ranged +${w.stats.bonusRanged}`);
    if (w.stats.bonusScout > 0) statParts.push(`Scout +${w.stats.bonusScout}`);
    if (w.stats.bonusSpeed > 0) statParts.push(`Speed +${w.stats.bonusSpeed}`);
    const effParts = w.effects.map((e) => {
      const m = EFFECT_META[e.id];
      return `${m.emoji} ${m.label} (${e.chance}% · ${e.power}${m.unit})`;
    });
    summaryEl.replaceChildren();
    const sLine = document.createElement("div");
    sLine.textContent = `Stats: ${statParts.length ? statParts.join(" · ") : "None"}`;
    const eLine = document.createElement("div");
    eLine.textContent = `Effects: ${effParts.length ? effParts.join(" · ") : "None"}`;
    const statusLine = document.createElement("div");
    statusLine.className = "wf-summary-status";
    statusLine.textContent = w.enabled ? "✓ Active in next game" : "○ Inactive (check box to equip)";
    summaryEl.append(sLine, eLine, statusLine);
  }

  function renderEditor(): void {
    editor.replaceChildren();
    const w = selected();
    if (!w) {
      const empty = document.createElement("p");
      empty.textContent = "Click + New to forge your first custom weapon.";
      editor.append(empty);
      summaryEl = null;
      return;
    }

    // Identity row
    const idRow = document.createElement("div");
    idRow.className = "wf-row";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "me-name wf-name-input";
    nameInput.maxLength = 32;
    nameInput.value = w.name;
    nameInput.placeholder = "Weapon name";
    nameInput.addEventListener("input", () => {
      w.name = nameInput.value.trim() || "Custom Weapon";
      persist();
      renderSidebar();
    });

    const slotSelect = document.createElement("select");
    slotSelect.className = "wf-select";
    for (const s of ["melee", "ranged"] as WeaponSlot[]) {
      const opt = document.createElement("option");
      opt.value = s;
      opt.textContent = s === "melee" ? "Melee" : "Ranged";
      opt.selected = w.slot === s;
      slotSelect.append(opt);
    }
    slotSelect.addEventListener("change", () => {
      w.slot = slotSelect.value as WeaponSlot;
      persist();
      renderSidebar();
    });

    const iconWrap = document.createElement("div");
    iconWrap.className = "wf-icons";
    for (const ic of ["club", "spear", "axe", "bow"] as WeaponIcon[]) {
      const ib = makeBtn(`wf-icon-opt${w.icon === ic ? " is-active" : ""}`, ICON_EMOJI[ic], () => {
        w.icon = ic;
        persist();
        render();
      });
      ib.title = ic;
      iconWrap.append(ib);
    }

    const dupBtn = makeBtn("me-btn wf-act-btn", "Duplicate", () => {
      const copy: CustomWeapon = JSON.parse(JSON.stringify(w));
      copy.id = createWeaponId();
      copy.name = `${w.name} Copy`.slice(0, 32);
      weapons.push(copy);
      selectedId = copy.id;
      persist();
      render();
    });
    const delBtn = makeBtn("me-btn wf-del-btn", "Delete", () => {
      if (weapons.length <= 1) {
        showToast("Keep at least one weapon in the forge.", true);
        return;
      }
      weapons = weapons.filter((x) => x.id !== w.id);
      selectedId = weapons[0]?.id ?? "";
      persist();
      render();
    });

    idRow.append(nameInput, slotSelect, iconWrap, dupBtn, delBtn);
    editor.append(idRow);

    // Summary preview
    summaryEl = document.createElement("div");
    summaryEl.className = "wf-summary";
    renderSummary();
    editor.append(summaryEl);

    // Stat bonuses section
    const statHeading = document.createElement("h3");
    statHeading.className = "wf-section-title";
    statHeading.textContent = "Villager Stat Bonuses";
    const statGrid = document.createElement("div");
    statGrid.className = "wf-stat-grid";
    for (const field of STAT_FIELDS) {
      const box = document.createElement("label");
      box.className = "wf-slider-box";
      const top = document.createElement("div");
      top.className = "wf-slider-top";
      const lbl = document.createElement("span");
      lbl.textContent = field.label;
      const val = document.createElement("strong");
      val.textContent = `${field.prefix}${w.stats[field.key]}`;
      top.append(lbl, val);

      const range = document.createElement("input");
      range.type = "range";
      range.min = String(field.min);
      range.max = String(field.max);
      range.step = "1";
      range.value = String(w.stats[field.key]);
      range.addEventListener("input", () => {
        w.stats[field.key] = Number(range.value);
        val.textContent = `${field.prefix}${w.stats[field.key]}`;
        persist();
        renderSummary();
      });
      box.append(top, range);
      statGrid.append(box);
    }
    editor.append(statHeading, statGrid);

    // On-hit effects section
    const effHeading = document.createElement("h3");
    effHeading.className = "wf-section-title";
    effHeading.textContent = "On-Hit Effects";
    const effGrid = document.createElement("div");
    effGrid.className = "wf-eff-grid";

    for (const eid of ALL_EFFECT_IDS) {
      const meta = EFFECT_META[eid];
      const existing = w.effects.find((e) => e.id === eid);
      const card = document.createElement("div");
      card.className = `wf-eff-card${existing ? " is-on" : ""}`;
      if (existing) card.style.borderColor = meta.color;

      const top = document.createElement("label");
      top.className = "wf-eff-top";
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = Boolean(existing);
      chk.addEventListener("change", () => {
        if (chk.checked) {
          w.effects.push({
            id: eid as WeaponEffectId,
            chance: meta.defaultChance,
            power: meta.defaultPower,
          });
        } else {
          w.effects = w.effects.filter((e) => e.id !== eid);
        }
        persist();
        render();
      });
      const lbl = document.createElement("span");
      lbl.className = "wf-eff-label";
      lbl.textContent = `${meta.emoji} ${meta.label}`;
      top.append(chk, lbl);

      const desc = document.createElement("small");
      desc.className = "wf-eff-desc";
      desc.textContent = meta.desc;

      card.append(top, desc);

      if (existing) {
        const sliders = document.createElement("div");
        sliders.className = "wf-eff-sliders";

        const cLbl = document.createElement("div");
        cLbl.className = "wf-mini-row";
        const cText = document.createElement("span");
        cText.textContent = `Chance ${existing.chance}%`;
        const cRange = document.createElement("input");
        cRange.type = "range";
        cRange.min = "10";
        cRange.max = "100";
        cRange.step = "5";
        cRange.value = String(existing.chance);
        cRange.addEventListener("input", () => {
          existing.chance = Number(cRange.value);
          cText.textContent = `Chance ${existing.chance}%`;
          persist();
          renderSummary();
        });
        cLbl.append(cText, cRange);

        const pLbl = document.createElement("div");
        pLbl.className = "wf-mini-row";
        const pText = document.createElement("span");
        pText.textContent = `Power ${existing.power}${meta.unit}`;
        const pRange = document.createElement("input");
        pRange.type = "range";
        pRange.min = String(meta.minPower);
        pRange.max = String(meta.maxPower);
        pRange.step = meta.unit === "%" ? "5" : "1";
        pRange.value = String(existing.power);
        pRange.addEventListener("input", () => {
          existing.power = Number(pRange.value);
          pText.textContent = `Power ${existing.power}${meta.unit}`;
          persist();
          renderSummary();
        });
        pLbl.append(pText, pRange);

        sliders.append(cLbl, pLbl);
        card.append(sliders);
      }

      effGrid.append(card);
    }
    editor.append(effHeading, effGrid);
  }

  function render(): void {
    renderSidebar();
    renderEditor();
  }

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    window.clearTimeout(toastTimer);
    root.remove();
    callbacks.onClose();
  };

  render();
  return close;
}
