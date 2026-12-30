package com.prehistorictribes.nativeapp.data

import android.content.Context
import com.prehistorictribes.nativeapp.model.CustomMapData
import com.prehistorictribes.nativeapp.model.CustomWeapon
import com.prehistorictribes.nativeapp.model.SaveSlotMeta
import org.json.JSONArray
import org.json.JSONObject

/**
 * Local persistence for 5 independent save slots, Custom Weapons, Custom Maps, and player prefs.
 */
class StorageManager(context: Context) {
    private val prefs = context.getSharedPreferences("pt_native_store", Context.MODE_PRIVATE)

    fun getPlayerName(): String = prefs.getString("player_name", "Player") ?: "Player"
    fun setPlayerName(name: String) {
        prefs.edit().putString("player_name", name.trim().ifEmpty { "Player" }.take(24)).apply()
    }

    // ---- Custom Weapons ----
    fun loadWeapons(): MutableList<CustomWeapon> {
        val raw = prefs.getString("custom_weapons", null) ?: return mutableListOf()
        return try {
            val arr = JSONArray(raw)
            MutableList(arr.length()) { i -> CustomWeapon.fromJson(arr.getJSONObject(i)) }
        } catch (_: Throwable) {
            mutableListOf()
        }
    }

    fun saveWeapons(list: List<CustomWeapon>) {
        val arr = JSONArray()
        for (w in list) arr.put(w.toJson())
        prefs.edit().putString("custom_weapons", arr.toString()).apply()
    }

    fun exportWeaponsJson(list: List<CustomWeapon>): String {
        val arr = JSONArray()
        for (w in list) arr.put(w.toJson())
        return arr.toString(2)
    }

    fun importWeaponsJson(json: String): List<CustomWeapon> {
        val trimmed = json.trim()
        return if (trimmed.startsWith("[")) {
            val arr = JSONArray(trimmed)
            List(arr.length()) { i -> CustomWeapon.fromJson(arr.getJSONObject(i)) }
        } else {
            listOf(CustomWeapon.fromJson(JSONObject(trimmed)))
        }
    }

    // ---- Custom Maps ----
    fun loadMaps(): MutableList<CustomMapData> {
        val raw = prefs.getString("custom_maps", null) ?: return mutableListOf()
        return try {
            val arr = JSONArray(raw)
            MutableList(arr.length()) { i -> CustomMapData.fromJson(arr.getJSONObject(i)) }
        } catch (_: Throwable) {
            mutableListOf()
        }
    }

    fun saveMaps(list: List<CustomMapData>) {
        val arr = JSONArray()
        for (m in list) arr.put(m.toJson())
        prefs.edit().putString("custom_maps", arr.toString()).apply()
    }

    // ---- 5 Independent Save Slots ----
    fun getSaveMetas(): List<SaveSlotMeta> = (1..5).map { slot ->
        val raw = prefs.getString("save_slot_$slot", null)
        if (raw.isNullOrBlank()) {
            SaveSlotMeta(slot, "Empty Slot $slot", 0L, "", 0, true)
        } else {
            try {
                val o = JSONObject(raw)
                SaveSlotMeta(
                    slot = slot,
                    label = o.optString("label", "Save $slot"),
                    timestamp = o.optLong("timestamp", 0L),
                    mapName = o.optString("mapName", "Tribe Valley"),
                    villagerCount = o.optInt("villagerCount", 0),
                    isEmpty = false
                )
            } catch (_: Throwable) {
                SaveSlotMeta(slot, "Corrupted Slot $slot", 0L, "", 0, true)
            }
        }
    }

    fun saveSlot(slot: Int, snapshot: JSONObject) {
        prefs.edit().putString("save_slot_$slot", snapshot.toString()).apply()
    }

    fun loadSlot(slot: Int): JSONObject? {
        val raw = prefs.getString("save_slot_$slot", null) ?: return null
        return try {
            JSONObject(raw)
        } catch (_: Throwable) {
            null
        }
    }

    fun deleteSlot(slot: Int) {
        prefs.edit().remove("save_slot_$slot").apply()
    }
}
