package com.prehistorictribes.nativeapp.render

import android.content.Context
import android.graphics.*
import com.prehistorictribes.nativeapp.model.BuildingType
import com.prehistorictribes.nativeapp.model.ResourceType
import com.prehistorictribes.nativeapp.model.WeaponBase

/**
 * Loads the real extracted HD WebP art from assets/hd/ once into compact,
 * GPU-friendly cached Bitmaps so gameplay renders at a locked 60 FPS with
 * zero per-frame decoding or allocations.
 */
class SpriteLibrary(private val context: Context) {

    private val buildings = mutableMapOf<BuildingType, Bitmap>()
    private val resources = mutableMapOf<ResourceType, Bitmap>()
    private val weapons = mutableMapOf<WeaponBase, Bitmap>()
    private var villagerMan: Bitmap? = null
    private var villagerWoman: Bitmap? = null
    private var villagerChief: Bitmap? = null
    private var groundTileGrass: Bitmap? = null
    private var groundTileForest: Bitmap? = null
    private var groundTileSand: Bitmap? = null
    private var groundTileRock: Bitmap? = null
    private var groundTileWater: Bitmap? = null

    val team1TintFilter: ColorFilter = PorterDuffColorFilter(0x66EF4444, PorterDuff.Mode.SRC_ATOP)
    val team0TintFilter: ColorFilter = PorterDuffColorFilter(0x333B82F6, PorterDuff.Mode.SRC_ATOP)
    val buildGhostFilter: ColorFilter = PorterDuffColorFilter(0x99FACC15.toInt(), PorterDuff.Mode.SRC_ATOP)

    @Volatile var loaded: Boolean = false
        private set

    fun loadAll() {
        if (loaded) return
        try {
            // Buildings (real HD artwork from web/public/hd/ui/)
            loadScaled("hd/ui/bld-pia-center.webp", 96)?.let { buildings[BuildingType.CAMPFIRE] = it }
            loadScaled("hd/ui/bld-hut.webp", 88)?.let { buildings[BuildingType.HUT] = it }
            loadScaled("hd/ui/bld-kitchen.webp", 92)?.let { buildings[BuildingType.KITCHEN] = it }
            loadScaled("hd/ui/bld-gym.webp", 92)?.let { buildings[BuildingType.GYM] = it }
            loadScaled("hd/ui/bld-armoury.webp", 92)?.let { buildings[BuildingType.ARMORY] = it }
            loadScaled("hd/ui/bld-range.webp", 92)?.let { buildings[BuildingType.RANGE] = it }
            loadScaled("hd/ui/bld-tower.webp", 72)?.let { buildings[BuildingType.TOWER] = it }

            // Resources
            loadScaled("hd/ui/sk-bush.webp", 48)?.let { resources[ResourceType.FOOD] = it }
            loadScaled("hd/ui/sk-basket-wood.webp", 48)?.let { resources[ResourceType.WOOD] = it }
            loadScaled("hd/ui/sk-basket-stone.webp", 48)?.let { resources[ResourceType.STONE] = it }
            loadScaled("hd/ui/sk-basket-meat.webp", 48)?.let { resources[ResourceType.MEAT] = it }

            // Villagers (authentic Prehistoric Tribes character portraits)
            villagerMan = loadScaled("hd/ui/pt-man.webp", 44)
            villagerWoman = loadScaled("hd/ui/pt-woman.webp", 44)
            villagerChief = loadScaled("hd/ui/pt-chief.webp", 48)

            // Weapons
            loadScaled("hd/ui/spear.webp", 36)?.let { weapons[WeaponBase.SPEAR] = it }
            loadScaled("hd/ui/club.webp", 36)?.let { weapons[WeaponBase.CLUB] = it }
            loadScaled("hd/ui/stone-axe.webp", 36)?.let { weapons[WeaponBase.AXE] = it }
            loadScaled("hd/ui/bone-mace.webp", 36)?.let { weapons[WeaponBase.BOW] = it }

            // Real HD ground terrain textures sliced from terrain/*.webp (lightweight!)
            groundTileGrass = loadCroppedTile("hd/terrain/4.webp", 0, 0, 64, 64)
            groundTileForest = loadCroppedTile("hd/terrain/6.webp", 0, 0, 64, 64)
            groundTileSand = loadCroppedTile("hd/terrain/8.webp", 0, 0, 64, 64)
            groundTileRock = loadCroppedTile("hd/terrain/16.webp", 0, 0, 64, 64)
            groundTileWater = loadCroppedTile("hd/terrain/13.webp", 0, 0, 64, 64)

            loaded = true
        } catch (_: Throwable) {
            // Fall back gracefully to procedural drawing if any asset is missing
        }
    }

    fun building(type: BuildingType): Bitmap? = buildings[type]
    fun resource(type: ResourceType): Bitmap? = resources[type]
    fun weapon(base: WeaponBase): Bitmap? = weapons[base]
    fun villager(unitId: Int, isArmed: Boolean): Bitmap? {
        if (isArmed && villagerChief != null && unitId % 5 == 0) return villagerChief
        return if (unitId % 2 == 0) villagerMan else villagerWoman
    }

    fun groundTileGrass(): Bitmap? = groundTileGrass
    fun groundTileForest(): Bitmap? = groundTileForest
    fun groundTileSand(): Bitmap? = groundTileSand
    fun groundTileRock(): Bitmap? = groundTileRock
    fun groundTileWater(): Bitmap? = groundTileWater

    private fun loadScaled(assetPath: String, maxSizePx: Int): Bitmap? {
        return try {
            val raw = context.assets.open(assetPath).use { stream ->
                BitmapFactory.decodeStream(stream)
            } ?: return null
            val scale = maxSizePx.toFloat() / maxOf(raw.width, raw.height).coerceAtLeast(1)
            if (scale >= 0.99f) return raw
            val nw = (raw.width * scale).toInt().coerceAtLeast(1)
            val nh = (raw.height * scale).toInt().coerceAtLeast(1)
            val scaled = Bitmap.createScaledBitmap(raw, nw, nh, true)
            if (scaled !== raw) raw.recycle()
            scaled
        } catch (_: Throwable) {
            null
        }
    }

    private fun loadCroppedTile(assetPath: String, sx: Int, sy: Int, w: Int, h: Int): Bitmap? {
        return try {
            val opts = BitmapFactory.Options().apply { inSampleSize = 2 }
            val raw = context.assets.open(assetPath).use { stream ->
                BitmapFactory.decodeStream(stream, null, opts)
            } ?: return null
            val cw = w.coerceAtMost(raw.width)
            val ch = h.coerceAtMost(raw.height)
            val cx = sx.coerceIn(0, (raw.width - cw).coerceAtLeast(0))
            val cy = sy.coerceIn(0, (raw.height - ch).coerceAtLeast(0))
            val cropped = Bitmap.createBitmap(raw, cx, cy, cw, ch)
            val scaled = Bitmap.createScaledBitmap(cropped, 32, 32, true)
            if (scaled !== cropped) cropped.recycle()
            if (cropped !== raw) raw.recycle()
            scaled
        } catch (_: Throwable) {
            null
        }
    }
}
