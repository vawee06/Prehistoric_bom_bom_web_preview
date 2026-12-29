/**
 * Modal UI for managing multiple save slots (Slots 1..5).
 * Can be opened from the Start Menu (load) or In-Game HUD (save & load).
 */

import type { LegacyRuntimeState } from "../core/LegacyRuntimeState";
import { deleteSaveSlot, listSaveSlots, loadFromSlot, SAVE_SLOT_COUNT, saveToSlot } from "../save/MultiSaveSlots";

export interface SaveSlotsModalOptions {
  allowSave: boolean;
  onLoaded?: () => void;
  onClose: () => void;
}

function formatWhen(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function openSaveSlotsModal(
  app: HTMLElement,
  rt: LegacyRuntimeState,
  options: SaveSlotsModalOptions,
): () => void {
  const backdrop = document.createElement("div");
  backdrop.className = "pt-modal-backdrop";
  const panel = document.createElement("div");
  panel.className = "pt-modal save-slots-modal";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Save Slots");
  backdrop.append(panel);
  app.append(backdrop);

  let statusText = "";
  let statusError = false;

  const setStatus = (msg: string, isError = false) => {
    statusText = msg;
    statusError = isError;
    render();
  };

  function render(): void {
    panel.replaceChildren();
    const head = document.createElement("div");
    head.className = "pt-modal-head";
    const title = document.createElement("h2");
    title.textContent = "💾 Save Slots";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "me-btn me-sm-btn";
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", close);
    head.append(title, closeBtn);
    panel.append(head);

    if (statusText) {
      const status = document.createElement("p");
      status.className = `pt-modal-status${statusError ? " is-error" : ""}`;
      status.textContent = statusText;
      panel.append(status);
    }

    const slots = listSaveSlots();
    const list = document.createElement("div");
    list.className = "ss-list";

    for (let i = 0; i < SAVE_SLOT_COUNT; i += 1) {
      const slotNum = i + 1;
      const meta = slots[i];
      const card = document.createElement("div");
      card.className = `ss-card${meta ? " is-filled" : ""}`;

      const info = document.createElement("div");
      info.className = "ss-info";
      const labelRow = document.createElement("div");
      labelRow.className = "ss-label-row";
      const badge = document.createElement("span");
      badge.className = "ss-badge";
      badge.textContent = `Slot ${slotNum}`;
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.className = "ss-name-input";
      nameInput.maxLength = 32;
      nameInput.placeholder = `Save Slot ${slotNum}`;
      nameInput.value = meta?.label ?? "";
      labelRow.append(badge, nameInput);
      info.append(labelRow);

      const details = document.createElement("div");
      details.className = "ss-details";
      if (meta) {
        const mapLabel = meta.hasCustomMap ? `Custom: ${meta.customMapName || "Map"}` : `Map #${meta.mission + 1}`;
        details.textContent = `${mapLabel} · Pop ${meta.population} · 🍖${meta.food} 🪵${meta.wood} 🪨${meta.stone} 🦴${meta.bones} · ${formatWhen(meta.savedAt)}`;
      } else {
        details.textContent = "Empty slot";
      }
      info.append(details);

      const actions = document.createElement("div");
      actions.className = "ss-actions";

      if (options.allowSave) {
        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "me-btn ss-save-btn";
        saveBtn.textContent = meta ? "Overwrite" : "Save";
        saveBtn.addEventListener("click", () => {
          try {
            saveToSlot(rt, slotNum, nameInput.value);
            setStatus(`Saved to Slot ${slotNum}!`);
          } catch {
            setStatus(`Failed to save Slot ${slotNum} (storage full?).`, true);
          }
        });
        actions.append(saveBtn);
      }

      const loadBtn = document.createElement("button");
      loadBtn.type = "button";
      loadBtn.className = "me-btn ss-load-btn";
      loadBtn.textContent = "Load";
      loadBtn.disabled = !meta;
      loadBtn.addEventListener("click", () => {
        try {
          if (loadFromSlot(rt, slotNum)) {
            options.onLoaded?.();
            close();
          } else {
            setStatus(`Could not load Slot ${slotNum}.`, true);
          }
        } catch {
          setStatus(`Error loading Slot ${slotNum}.`, true);
        }
      });
      actions.append(loadBtn);

      if (meta) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "me-btn ss-del-btn";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", () => {
          deleteSaveSlot(slotNum);
          setStatus(`Deleted Slot ${slotNum}.`);
        });
        actions.append(delBtn);
      }

      card.append(info, actions);
      list.append(card);
    }

    panel.append(list);
  }

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    options.onClose();
  };

  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  render();
  return close;
}
