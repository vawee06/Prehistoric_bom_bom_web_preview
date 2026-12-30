package com.prehistorictribes.nativeapp.model

import org.json.JSONArray
import org.json.JSONObject

enum class TileType(val code: Int, val walkable: Boolean, val buildable: Boolean) {
    GRASS(0, true, true),
    FOREST(1, true, false),
    SAND(2, true, true),
    WATER(3, false, false),
    ROCK(4, false, false),
    SNOW(5, true, true);

    companion object {
        fun fromCode(code: Int): TileType = entries.firstOrNull { it.code == code } ?: GRASS
    }
}

enum class FogState(val code: Byte) {
    UNEXPLORED(0),
    EXPLORED(1),
    VISIBLE(2)
}

enum class ResourceType(val label: String, val icon: String, val regenSec: Float) {
    FOOD("Berries", "F", 28f),
    WOOD("Tree", "W", 32f),
    STONE("Stone", "S", 36f),
    MEAT("Boar", "M", 40f)
}

enum class BuildingType(
    val label: String,
    val shortLabel: String,
    val foodCost: Int,
    val woodCost: Int,
    val stoneCost: Int,
    val maxHp: Int,
    val sizeTiles: Int
) {
    CAMPFIRE("Campfire", "Fire", 0, 10, 5, 160, 2),
    HUT("Hut", "Hut", 0, 12, 4, 140, 2),
    KITCHEN("Kitchen", "Cook", 10, 18, 6, 170, 2),
    GYM("Gym", "Gym", 8, 16, 12, 200, 2),
    ARMORY("Armory", "Arm", 10, 20, 18, 220, 2),
    RANGE("Range", "Rng", 8, 18, 10, 180, 2),
    TOWER("Tower", "Twr", 5, 16, 20, 260, 1)
}

enum class VillagerJob(val label: String) {
    IDLE("Idle"),
    GATHERER("Gatherer"),
    BUILDER("Builder"),
    CHEF("Chef"),
    DJ("DJ"),
    SMITH("Smith"),
    GUARD("Guard"),
    TRAINER("Trainer")
}

enum class WeaponEffect(val label: String, val colorHex: Int) {
    NONE("None", 0xFFD6C3A5.toInt()),
    STUN("Stun", 0xFFFDE047.toInt()),
    FLAME("Flame", 0xFFFB923C.toInt()),
    FROST("Frost", 0xFF67E8F9.toInt()),
    POISON("Poison", 0xFF86EFAC.toInt()),
    LIFESTEAL("Lifesteal", 0xFFF472B6.toInt()),
    CRIT("Crit", 0xFFF87171.toInt());

    companion object {
        fun fromName(name: String): WeaponEffect =
            entries.firstOrNull { it.name.equals(name, ignoreCase = true) } ?: NONE
    }
}

enum class WeaponBase(val label: String, val isRanged: Boolean) {
    CLUB("Club", false),
    SPEAR("Spear", true),
    AXE("Axe", false),
    BOW("Bow", true);

    companion object {
        fun fromName(name: String): WeaponBase =
            entries.firstOrNull { it.name.equals(name, ignoreCase = true) } ?: SPEAR
    }
}

enum class WeatherMode(val label: String) {
    CLEAR("Clear"),
    RAIN("Rain"),
    STORM("Storm")
}

enum class MapTheme(val label: String) {
    MEADOW("Meadow"),
    DESERT("Desert"),
    FOREST("Forest"),
    SNOW("Snow");

    companion object {
        fun fromName(name: String): MapTheme =
            entries.firstOrNull { it.name.equals(name, ignoreCase = true) } ?: MEADOW
    }
}

data class CustomWeapon(
    val id: String,
    val name: String,
    val base: WeaponBase,
    val atkBonus: Int,
    val defBonus: Int,
    val spdBonus: Int,
    val hpBonus: Int,
    val effect: WeaponEffect,
    val effectPower: Int,
    val woodCost: Int = 8,
    val stoneCost: Int = 6
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("base", base.name.lowercase())
        put("atkBonus", atkBonus)
        put("defBonus", defBonus)
        put("spdBonus", spdBonus)
        put("hpBonus", hpBonus)
        put("effect", effect.name.lowercase())
        put("effectPower", effectPower)
        put("woodCost", woodCost)
        put("stoneCost", stoneCost)
    }

    companion object {
        fun fromJson(o: JSONObject): CustomWeapon = CustomWeapon(
            id = o.optString("id", "wpn_${System.currentTimeMillis()}"),
            name = o.optString("name", "Custom Spear").take(24),
            base = WeaponBase.fromName(o.optString("base", "spear")),
            atkBonus = o.optInt("atkBonus", 4).coerceIn(0, 40),
            defBonus = o.optInt("defBonus", 1).coerceIn(0, 25),
            spdBonus = o.optInt("spdBonus", 0).coerceIn(0, 20),
            hpBonus = o.optInt("hpBonus", 10).coerceIn(0, 120),
            effect = WeaponEffect.fromName(o.optString("effect", "none")),
            effectPower = o.optInt("effectPower", 10).coerceIn(1, 50),
            woodCost = o.optInt("woodCost", 8).coerceIn(1, 80),
            stoneCost = o.optInt("stoneCost", 6).coerceIn(1, 80)
        )
    }
}

data class CustomMapData(
    val id: String,
    val name: String,
    val width: Int,
    val height: Int,
    val theme: MapTheme,
    val seed: Int,
    val resourceDensity: Int,
    val symmetrical: Boolean,
    val tiles: IntArray
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("width", width)
        put("height", height)
        put("theme", theme.name.lowercase())
        put("seed", seed)
        put("resourceDensity", resourceDensity)
        put("symmetrical", symmetrical)
        val arr = JSONArray()
        for (t in tiles) arr.put(t)
        put("tiles", arr)
    }

    companion object {
        fun fromJson(o: JSONObject): CustomMapData {
            val w = o.optInt("width", 56).coerceIn(32, 96)
            val h = o.optInt("height", 56).coerceIn(32, 96)
            val arr = o.optJSONArray("tiles")
            val tiles = IntArray(w * h)
            if (arr != null) {
                val n = minOf(arr.length(), tiles.size)
                for (i in 0 until n) tiles[i] = arr.optInt(i, 0)
            }
            return CustomMapData(
                id = o.optString("id", "map_${System.currentTimeMillis()}"),
                name = o.optString("name", "Custom Map").take(28),
                width = w,
                height = h,
                theme = MapTheme.fromName(o.optString("theme", "meadow")),
                seed = o.optInt("seed", 1337),
                resourceDensity = o.optInt("resourceDensity", 2).coerceIn(1, 4),
                symmetrical = o.optBoolean("symmetrical", true),
                tiles = tiles
            )
        }
    }
}

data class SaveSlotMeta(
    val slot: Int,
    val label: String,
    val timestamp: Long,
    val mapName: String,
    val villagerCount: Int,
    val isEmpty: Boolean
)

data class LanRoomInfo(
    val id: String,
    val name: String,
    val hostName: String,
    val isPrivate: Boolean,
    val playerCount: Int,
    val maxPlayers: Int,
    val status: String
)

data class LanPlayerInfo(
    val id: String,
    val name: String,
    val status: String
)

data class IncomingInvite(
    val fromId: String,
    val fromName: String,
    val roomId: String,
    val roomName: String
)

data class DiscoveredHost(
    val serviceName: String,
    val host: String,
    val port: Int
)

data class Stockpile(
    var food: Int = 40,
    var wood: Int = 55,
    var stone: Int = 35
)

data class ResourceNode(
    val id: Int,
    val type: ResourceType,
    val tileX: Int,
    val tileY: Int,
    var amount: Int,
    val maxAmount: Int,
    var cooldown: Float = 0f
)

data class Building(
    val id: Int,
    val team: Int,
    val type: BuildingType,
    val tileX: Int,
    val tileY: Int,
    var hp: Int,
    val maxHp: Int,
    var progress: Float = 1f,
    var workTimer: Float = 0f
) {
    val isComplete: Boolean get() = progress >= 1f
}

data class UnitEntity(
    val id: Int,
    val team: Int,
    var name: String,
    var x: Float,
    var y: Float,
    var hp: Float,
    var maxHp: Float,
    var atk: Float,
    var def: Float,
    var speed: Float,
    var job: VillagerJob = VillagerJob.IDLE,
    var morale: Float = 80f,
    var weaponId: String? = null,
    var weaponName: String? = null,
    var weaponEffect: WeaponEffect = WeaponEffect.NONE,
    var weaponPower: Int = 0,
    var isRanged: Boolean = false,
    var targetX: Float = x,
    var targetY: Float = y,
    var hasMoveTarget: Boolean = false,
    var targetUnitId: Int = -1,
    var targetBuildingId: Int = -1,
    var targetResourceId: Int = -1,
    var carryType: ResourceType? = null,
    var carryAmount: Int = 0,
    var attackCooldown: Float = 0f,
    var stunTimer: Float = 0f,
    var burnTimer: Float = 0f,
    var frostTimer: Float = 0f,
    var poisonTimer: Float = 0f,
    var dotTickTimer: Float = 0f,
    var shelterBuildingId: Int = -1,
    var trainTimer: Float = 0f,
    var animPhase: Float = 0f,
    var selected: Boolean = false
)

data class Projectile(
    val x: Float,
    val y: Float,
    val startX: Float,
    val startY: Float,
    val targetUnitId: Int,
    var endX: Float,
    var endY: Float,
    val speed: Float,
    var progress: Float,
    val color: Int,
    val effect: WeaponEffect,
    val damage: Float,
    val attackerTeam: Int,
    val attackerId: Int,
    val effectPower: Int
)

data class FxBurst(
    var x: Float,
    var y: Float,
    var radius: Float,
    var maxRadius: Float,
    var life: Float,
    var maxLife: Float,
    val color: Int,
    val label: String
)

data class RainDrop(
    var x: Float,
    var y: Float,
    val speed: Float,
    val len: Float
)
