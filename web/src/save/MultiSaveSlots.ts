/**
 * Multiple independent save slots (Slots 1..5) stored in localStorage.
 * Reuses the exact RmsGameplayRecord binary serializer so full world/unit/building
 * state, villager names, and optional custom maps are preserved cleanly.
 */

import type { LegacyRuntimeState } from "../core/LegacyRuntimeState";
import type { CustomMapData } from "../editor/CustomMap";
import { decodeGameplayRecord, encodeGameplayRecord } from "./RmsGameplayRecord";
import { runSubsystemN } from "../sim/tribe/TribeRuntime";

export const SAVE_SLOT_COUNT = 5;
const KEY_PREFIX = "pt.saveSlot.";

export interface SaveSlotMeta {
  slot: number;
  label: string;
  savedAt: string;
  mission: number;
  difficulty: number;
  population: number;
  food: number;
  wood: number;
  stone: number;
  bones: number;
  hasCustomMap: boolean;
  customMapName?: string;
}

interface StoredSlot {
  meta: SaveSlotMeta;
  recordBase64: string;
  names: string[];
  customMap: CustomMapData | null;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function readRawSlot(slot: number): StoredSlot | null {
  try {
    const raw = localStorage.getItem(`${KEY_PREFIX}${slot}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSlot;
    if (!parsed || !parsed.meta || typeof parsed.recordBase64 !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function listSaveSlots(): (SaveSlotMeta | null)[] {
  const out: (SaveSlotMeta | null)[] = [];
  for (let s = 1; s <= SAVE_SLOT_COUNT; s += 1) {
    out.push(readRawSlot(s)?.meta ?? null);
  }
  return out;
}

export function saveToSlot(rt: LegacyRuntimeState, slot: number, label?: string): SaveSlotMeta {
  if (slot < 1 || slot > SAVE_SLOT_COUNT) throw new Error(`Invalid slot: ${slot}`);
  const record = rt.snapshotGameplayRecord();
  const encoded = encodeGameplayRecord(record);

  const row = rt.mainArrays.aShort[0];
  const table = rt.packedOffsets[146] ?? 0;
  const val = (i: number) => row?.[rt.packedBytes[table + i] ?? 0] ?? 0;

  const meta: SaveSlotMeta = {
    slot,
    label: (label?.trim() || rt.customMap?.name || `Save Slot ${slot}`).slice(0, 36),
    savedAt: new Date().toISOString(),
    mission: rt.game.mission,
    difficulty: rt.game.difficulty,
    population: val(0),
    food: val(1),
    wood: val(2),
    stone: val(3),
    bones: val(4),
    hasCustomMap: Boolean(rt.customMap),
    customMapName: rt.customMap?.name,
  };

  const payload: StoredSlot = {
    meta,
    recordBase64: bytesToBase64(encoded),
    names: Array.from(rt.unitNames, (n) => n ?? ""),
    customMap: rt.customMap ?? null,
  };

  localStorage.setItem(`${KEY_PREFIX}${slot}`, JSON.stringify(payload));
  return meta;
}

export function loadFromSlot(rt: LegacyRuntimeState, slot: number): boolean {
  const stored = readRawSlot(slot);
  if (!stored) return false;

  const bytes = base64ToBytes(stored.recordBase64);
  const mapWidth = rt.game.mapWidth || 40;
  const mapHeight = rt.game.mapHeight || 32;
  const record = decodeGameplayRecord(bytes, mapWidth, mapHeight);
  if (!record) return false;

  rt.customMap = stored.customMap ?? null;
  rt.resetMapEntryAllocation(record.qByte & 0xff);
  if (rt.maResource && rt.packedData) {
    rt.loadMap(record.qByte & 0xff);
  }
  rt.hydrateGameplayRecord(record);
  rt.unitNames.forEach((_, id) => {
    rt.unitNames[id] = stored.names[id] ?? "";
  });
  rt.game.difficulty = record.dByte;
  runSubsystemN(rt);
  rt.runSubsystemJ(record.qByte & 0xff);
  rt.runSpatialPass({});
  rt.normalizeEntityViewport();
  rt.game.JByte = rt.game.cameraColumn;
  rt.game.cameraSavedKByte = rt.game.cameraRow;
  rt.game.loopMode = 1;
  rt.game.screen = 28;
  rt.game.AFlag = true;
  return true;
}

export function deleteSaveSlot(slot: number): void {
  try {
    localStorage.removeItem(`${KEY_PREFIX}${slot}`);
  } catch {
    /* ignore */
  }
}
