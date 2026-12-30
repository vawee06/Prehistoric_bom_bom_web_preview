package com.prehistorictribes.nativeapp.sim

import com.prehistorictribes.nativeapp.audio.SoundEngine
import com.prehistorictribes.nativeapp.model.*
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.*
import kotlin.random.Random

/**
 * Pure Kotlin fixed-timestep simulation engine.
 * Designed for zero-lag execution on mobile hardware with strict FX caps and no GC churn.
 */
class GameEngine(private val sound: SoundEngine) {
    companion object {
        const val TILE_SIZE = 32f
        const val MAX_PROJECTILES = 24
        const val MAX_BURSTS = 20
        const val MAX_RAIN = 110
    }

    var mapWidth = 56
    var mapHeight = 56
    var mapName = "Prehistoric Valley"
    var mapTheme = MapTheme.MEADOW
    var tiles = IntArray(mapWidth * mapHeight)
    var fog = ByteArray(mapWidth * mapHeight) // indexed for localTeam

    val resources = mutableListOf<ResourceNode>()
    val buildings = mutableListOf<Building>()
    val units = mutableListOf<UnitEntity>()
    val projectiles = mutableListOf<Projectile>()
    val bursts = mutableListOf<FxBurst>()
    val rainDrops = mutableListOf<RainDrop>()
    val stock = arrayOf(Stockpile(), Stockpile())
    var customWeapons: List<CustomWeapon> = emptyList()

    var localTeam = 0
    var multiplayer = false
    var fogEnabled = true
    var aiTeam0 = false
    var aiTeam1 = true
    var callToArms = false
    var customWeaponsEnabled = true
    var weather = WeatherMode.CLEAR
    var weatherTimer = 45f
    var lightningFlash = 0f
    var pendingBuildType: BuildingType? = null
    var pendingCallToArms = false
    var victoryBanner: String? = null
    var gameTime = 0f

    private var nextId = 1
    private var rng = Random(1337)
    private var aiThinkTimer = 0f
    private var fogTimer = 0f
    private var onRemoteCommand: ((JSONObject) -> Unit)? = null

    private val tribalNames = listOf(
        "Ugg", "Bora", "Tala", "Krog", "Nara", "Zog", "Mira", "Peb",
        "Raka", "Suna", "Dorn", "Luma", "Grug", "Vea", "Kael", "Yara",
        "Oruk", "Tika", "Bram", "Fina", "Horg", "Zara", "Moka", "Niko"
    )

    val lock = Any()

    fun setRemoteSender(sender: ((JSONObject) -> Unit)?) {
        onRemoteCommand = sender
    }

    fun generateMap(
        name: String = "Prehistoric Valley",
        width: Int = 56,
        height: Int = 56,
        theme: MapTheme = MapTheme.MEADOW,
        seed: Int = Random.nextInt(1, 999999),
        resourceDensity: Int = 2,
        symmetrical: Boolean = true
    ): CustomMapData {
        val r = Random(seed)
        val t = IntArray(width * height)
        val baseTile = when (theme) {
            MapTheme.MEADOW -> TileType.GRASS.code
            MapTheme.DESERT -> TileType.SAND.code
            MapTheme.FOREST -> TileType.GRASS.code
            MapTheme.SNOW -> TileType.SNOW.code
        }
        t.fill(baseTile)

        // Organic water/rock/forest patches
        val patchCount = (width * height) / 140
        for (i in 0 until patchCount) {
            val cx = r.nextInt(4, width - 4)
            val cy = r.nextInt(4, height - 4)
            val rad = r.nextInt(2, 5)
            val type = when {
                i % 6 == 0 -> TileType.WATER.code
                i % 5 == 0 -> TileType.ROCK.code
                theme == MapTheme.DESERT && i % 2 == 0 -> TileType.SAND.code
                else -> TileType.FOREST.code
            }
            for (dy in -rad..rad) {
                for (dx in -rad..rad) {
                    if (dx * dx + dy * dy <= rad * rad + r.nextInt(-1, 2)) {
                        val x = cx + dx
                        val y = cy + dy
                        if (x in 1 until width - 1 && y in 1 until height - 1) {
                            t[y * width + x] = type
                            if (symmetrical) {
                                val mx = width - 1 - x
                                val my = height - 1 - y
                                t[my * width + mx] = type
                            }
                        }
                    }
                }
            }
        }

        // Keep both base areas clear
        clearCircle(t, width, height, 9, 9, 6, baseTile)
        clearCircle(t, width, height, width - 10, height - 10, 6, baseTile)

        return CustomMapData(
            id = "map_${seed}",
            name = name,
            width = width,
            height = height,
            theme = theme,
            seed = seed,
            resourceDensity = resourceDensity,
            symmetrical = symmetrical,
            tiles = t
        )
    }

    private fun clearCircle(t: IntArray, w: Int, h: Int, cx: Int, cy: Int, r: Int, fill: Int) {
        for (dy in -r..r) {
            for (dx in -r..r) {
                val x = cx + dx
                val y = cy + dy
                if (x in 0 until w && y in 0 until h && dx * dx + dy * dy <= r * r) {
                    t[y * w + x] = fill
                }
            }
        }
    }

    fun startNewMatch(
        map: CustomMapData,
        localTeam: Int = 0,
        isMultiplayer: Boolean = false,
        weapons: List<CustomWeapon> = customWeapons
    ) = synchronized(lock) {
        this.mapWidth = map.width
        this.mapHeight = map.height
        this.mapName = map.name
        this.mapTheme = map.theme
        this.tiles = map.tiles.copyOf()
        this.fog = ByteArray(mapWidth * mapHeight)
        this.localTeam = localTeam
        this.multiplayer = isMultiplayer
        this.fogEnabled = true
        this.aiTeam0 = false
        this.aiTeam1 = !isMultiplayer
        this.callToArms = false
        this.pendingBuildType = null
        this.pendingCallToArms = false
        this.victoryBanner = null
        this.gameTime = 0f
        this.weather = WeatherMode.CLEAR
        this.weatherTimer = if (isMultiplayer) 28f else 45f
        this.lightningFlash = 0f
        this.nextId = 1
        this.rng = Random(map.seed)
        this.customWeapons = weapons

        resources.clear()
        buildings.clear()
        units.clear()
        projectiles.clear()
        bursts.clear()
        stock[0] = Stockpile(food = 45, wood = 65, stone = 40)
        stock[1] = Stockpile(food = 45, wood = 65, stone = 40)

        // Scatter resource nodes
        val targetNodes = (mapWidth * mapHeight / 42) * map.resourceDensity.coerceIn(1, 3) / 2
        for (i in 0 until targetNodes) {
            val tx = rng.nextInt(3, mapWidth - 3)
            val ty = rng.nextInt(3, mapHeight - 3)
            if (isWalkableTile(tx, ty)) {
                val rType = when (i % 4) {
                    0 -> ResourceType.FOOD
                    1 -> ResourceType.WOOD
                    2 -> ResourceType.STONE
                    else -> ResourceType.MEAT
                }
                addResource(rType, tx, ty, if (map.symmetrical) true else false)
            }
        }

        // Team 0 base (top-left)
        spawnBase(0, 8, 8)
        // Team 1 base (bottom-right)
        spawnBase(1, mapWidth - 10, mapHeight - 10)

        // Init rain particles
        rainDrops.clear()
        for (i in 0 until MAX_RAIN) {
            rainDrops.add(
                RainDrop(
                    x = rng.nextFloat() * 1600f,
                    y = rng.nextFloat() * 1000f,
                    speed = 380f + rng.nextFloat() * 260f,
                    len = 12f + rng.nextFloat() * 14f
                )
            )
        }

        updateFog()
    }

    private fun addResource(type: ResourceType, tx: Int, ty: Int, mirror: Boolean) {
        val maxAmt = when (type) {
            ResourceType.FOOD -> 40
            ResourceType.WOOD -> 60
            ResourceType.STONE -> 50
            ResourceType.MEAT -> 35
        }
        resources.add(ResourceNode(nextId++, type, tx, ty, maxAmt, maxAmt))
        if (mirror) {
            val mx = mapWidth - 1 - tx
            val my = mapHeight - 1 - ty
            if (mx != tx || my != ty) {
                resources.add(ResourceNode(nextId++, type, mx, my, maxAmt, maxAmt))
            }
        }
    }

    private fun spawnBase(team: Int, bx: Int, by: Int) {
        buildings.add(Building(nextId++, team, BuildingType.CAMPFIRE, bx, by, BuildingType.CAMPFIRE.maxHp, BuildingType.CAMPFIRE.maxHp, 1f))
        buildings.add(Building(nextId++, team, BuildingType.HUT, bx + 3, by, BuildingType.HUT.maxHp, BuildingType.HUT.maxHp, 1f))
        val jobs = listOf(
            VillagerJob.GATHERER, VillagerJob.GATHERER, VillagerJob.BUILDER,
            VillagerJob.GATHERER, VillagerJob.GUARD, VillagerJob.GATHERER,
            VillagerJob.IDLE, VillagerJob.GATHERER
        )
        for (i in jobs.indices) {
            val angle = i * (2f * PI.toFloat() / jobs.size)
            val ux = (bx + 1.5f + cos(angle) * 2.5f) * TILE_SIZE
            val uy = (by + 1.5f + sin(angle) * 2.5f) * TILE_SIZE
            val u = UnitEntity(
                id = nextId++,
                team = team,
                name = tribalNames[(team * 8 + i) % tribalNames.size],
                x = ux,
                y = uy,
                hp = 100f,
                maxHp = 100f,
                atk = 10f,
                def = 2f,
                speed = 68f,
                job = jobs[i],
                animPhase = rng.nextFloat() * 6f
            )
            units.add(u)
        }
    }

    fun getTile(tx: Int, ty: Int): TileType {
        if (tx < 0 || ty < 0 || tx >= mapWidth || ty >= mapHeight) return TileType.WATER
        return TileType.fromCode(tiles[ty * mapWidth + tx])
    }

    fun isWalkableTile(tx: Int, ty: Int): Boolean = getTile(tx, ty).walkable

    fun getFog(tx: Int, ty: Int): FogState {
        if (!fogEnabled) return FogState.VISIBLE
        if (tx < 0 || ty < 0 || tx >= mapWidth || ty >= mapHeight) return FogState.UNEXPLORED
        return when (fog[ty * mapWidth + tx].toInt()) {
            2 -> FogState.VISIBLE
            1 -> FogState.EXPLORED
            else -> FogState.UNEXPLORED
        }
    }

    /** Allow building on any EXPLORED or VISIBLE tile (blocks only UNEXPLORED). */
    fun canPlaceBuilding(type: BuildingType, tx: Int, ty: Int, team: Int): Boolean {
        val sz = type.sizeTiles
        if (tx < 1 || ty < 1 || tx + sz >= mapWidth || ty + sz >= mapHeight) return false
        val sp = stock[team]
        if (sp.food < type.foodCost || sp.wood < type.woodCost || sp.stone < type.stoneCost) return false
        for (dy in 0 until sz) {
            for (dx in 0 until sz) {
                val x = tx + dx
                val y = ty + dy
                if (!getTile(x, y).buildable) return false
                if (team == localTeam && fogEnabled && getFog(x, y) == FogState.UNEXPLORED) return false
            }
        }
        for (b in buildings) {
            val bsz = b.type.sizeTiles
            val overlap = !(tx + sz <= b.tileX || tx >= b.tileX + bsz || ty + sz <= b.tileY || ty >= b.tileY + bsz)
            if (overlap) return false
        }
        return true
    }

    fun placeBuilding(type: BuildingType, tx: Int, ty: Int, team: Int, fromRemote: Boolean = false): Boolean = synchronized(lock) {
        if (!canPlaceBuilding(type, tx, ty, team)) return false
        val sp = stock[team]
        sp.food -= type.foodCost
        sp.wood -= type.woodCost
        sp.stone -= type.stoneCost
        val b = Building(
            id = nextId++,
            team = team,
            type = type,
            tileX = tx,
            tileY = ty,
            hp = max(25, type.maxHp / 4),
            maxHp = type.maxHp,
            progress = 0.05f
        )
        buildings.add(b)
        if (team == localTeam) {
            pendingBuildType = null
            sound.playBuild()
        }
        // Assign nearest builder immediately
        units.filter { it.team == team && it.job == VillagerJob.BUILDER }
            .minByOrNull { dist(it.x, it.y, (tx + 1) * TILE_SIZE, (ty + 1) * TILE_SIZE) }
            ?.let { builder ->
                builder.targetBuildingId = b.id
                builder.targetX = (tx + type.sizeTiles * 0.5f) * TILE_SIZE
                builder.targetY = (ty + type.sizeTiles * 0.5f) * TILE_SIZE
                builder.hasMoveTarget = true
            }
        if (multiplayer && !fromRemote && team == localTeam) {
            onRemoteCommand?.invoke(JSONObject().apply {
                put("type", "build")
                put("kind", type.ordinal)
                put("x", tx)
                put("y", ty)
            })
        }
        return true
    }

    fun orderUnitsTo(worldX: Float, worldY: Float, team: Int = localTeam, fromRemote: Boolean = false) = synchronized(lock) {
        val selected = units.filter { it.team == team && it.selected }
        if (selected.isEmpty()) return
        val ids = JSONArray()
        selected.forEachIndexed { idx, u ->
            val offX = ((idx % 3) - 1) * 18f
            val offY = ((idx / 3) - 1) * 18f
            u.targetX = (worldX + offX).coerceIn(TILE_SIZE, (mapWidth - 1) * TILE_SIZE)
            u.targetY = (worldY + offY).coerceIn(TILE_SIZE, (mapHeight - 1) * TILE_SIZE)
            u.hasMoveTarget = true
            u.targetUnitId = -1
            u.targetResourceId = -1
            u.shelterBuildingId = -1
            ids.put(u.id)
        }
        if (team == localTeam) sound.playTap()
        if (multiplayer && !fromRemote && team == localTeam) {
            onRemoteCommand?.invoke(JSONObject().apply {
                put("type", "order")
                put("unitIds", ids)
                put("x", worldX.toDouble())
                put("y", worldY.toDouble())
            })
        }
    }

    fun triggerCallToArms(worldX: Float, worldY: Float) = synchronized(lock) {
        callToArms = true
        pendingCallToArms = false
        sound.playHorn()
        var idx = 0
        for (u in units) {
            if (u.team != localTeam) continue
            val offX = ((idx % 4) - 1.5f) * 20f
            val offY = ((idx / 4) - 1.5f) * 20f
            u.targetX = (worldX + offX).coerceIn(TILE_SIZE, (mapWidth - 1) * TILE_SIZE)
            u.targetY = (worldY + offY).coerceIn(TILE_SIZE, (mapHeight - 1) * TILE_SIZE)
            u.hasMoveTarget = true
            u.shelterBuildingId = -1
            idx++
        }
        addBurst(worldX, worldY, 64f, 0xFFFDE047.toInt(), "ARMS!")
    }

    fun recallFromArms() = synchronized(lock) {
        callToArms = false
        pendingCallToArms = false
        sound.playTap()
    }

    fun assignJob(unitId: Int, job: VillagerJob) = synchronized(lock) {
        val u = units.firstOrNull { it.id == unitId && it.team == localTeam } ?: return
        u.job = job
        u.targetUnitId = -1
        u.targetResourceId = -1
        u.targetBuildingId = -1
        u.shelterBuildingId = -1
        // Immediately direct unit to task
        executeJobImmediately(u)
    }

    fun applyRemoteCommand(msg: JSONObject): Unit = synchronized(lock) {
        val remoteTeam = if (localTeam == 0) 1 else 0
        when (msg.optString("type")) {
            "build" -> {
                val ord = msg.optInt("kind", 0)
                val type = BuildingType.entries.getOrNull(ord) ?: return@synchronized
                placeBuilding(type, msg.optInt("x", 0), msg.optInt("y", 0), remoteTeam, fromRemote = true)
            }
            "order" -> {
                val ids = msg.optJSONArray("unitIds") ?: return@synchronized
                val wx = msg.optDouble("x", 0.0).toFloat()
                val wy = msg.optDouble("y", 0.0).toFloat()
                val set = mutableSetOf<Int>()
                for (i in 0 until ids.length()) set.add(ids.optInt(i))
                var idx = 0
                for (u in units) {
                    if (u.team == remoteTeam && (set.isEmpty() || u.id in set)) {
                        u.targetX = wx + ((idx % 3) - 1) * 18f
                        u.targetY = wy + ((idx / 3) - 1) * 18f
                        u.hasMoveTarget = true
                        idx++
                    }
                }
            }
            "weather" -> {
                val mode = msg.optString("mode", "clear").uppercase()
                weather = WeatherMode.entries.firstOrNull { it.name == mode } ?: WeatherMode.CLEAR
                if (weather == WeatherMode.STORM) sound.playThunder()
            }
            else -> {}
        }
    }

    fun step(rawDt: Float) = synchronized(lock) {
        val dt = rawDt.coerceIn(0f, 0.05f)
        gameTime += dt

        // Weather progression
        weatherTimer -= dt
        if (lightningFlash > 0f) lightningFlash = (lightningFlash - dt * 2.5f).coerceAtLeast(0f)
        if (weatherTimer <= 0f) {
            weatherTimer = 28f + rng.nextFloat() * 30f
            if (!multiplayer || localTeam == 0) {
                val next = WeatherMode.entries[rng.nextInt(WeatherMode.entries.size)]
                weather = next
                if (weather == WeatherMode.STORM) {
                    lightningFlash = 0.85f
                    sound.playThunder()
                }
                if (multiplayer) {
                    onRemoteCommand?.invoke(JSONObject().apply {
                        put("type", "weather")
                        put("mode", next.name.lowercase())
                    })
                }
            }
        } else if (weather == WeatherMode.STORM && rng.nextFloat() < dt * 0.22f) {
            lightningFlash = 0.7f
            sound.playThunder()
        }

        // Update rain streaks
        if (weather != WeatherMode.CLEAR) {
            val speedMul = if (weather == WeatherMode.STORM) 1.55f else 1f
            for (d in rainDrops) {
                d.x -= d.speed * 0.35f * speedMul * dt
                d.y += d.speed * speedMul * dt
                if (d.y > 1000f) {
                    d.y = -20f
                    d.x = rng.nextFloat() * 1800f
                }
                if (d.x < -30f) d.x += 1800f
            }
        }

        // Resource regeneration cooldowns (~30s after depletion)
        for (res in resources) {
            if (res.amount <= 0) {
                res.cooldown -= dt
                if (res.cooldown <= 0f) {
                    res.amount = res.maxAmount
                    res.cooldown = 0f
                }
            }
        }

        // Buildings passive work (Kitchen heals/morale, Armory forges custom weapons, Tower shoots)
        stepBuildings(dt)

        // Units update
        stepUnits(dt)

        // Projectiles update
        stepProjectiles(dt)

        // FX bursts update
        val bIt = bursts.iterator()
        while (bIt.hasNext()) {
            val b = bIt.next()
            b.life -= dt
            b.radius = b.maxRadius * (1f - (b.life / b.maxLife).coerceIn(0f, 1f))
            if (b.life <= 0f) bIt.remove()
        }

        // AI tick (every 1.2s for CPU efficiency)
        aiThinkTimer -= dt
        if (aiThinkTimer <= 0f) {
            aiThinkTimer = 1.2f
            if (aiTeam0) runAi(0)
            if (aiTeam1) runAi(1)
        }

        // Fog update (every 0.35s)
        fogTimer -= dt
        if (fogTimer <= 0f) {
            fogTimer = 0.35f
            updateFog()
        }

        // Victory banner (never auto-closes game — endless play supported)
        if (victoryBanner == null) {
            val t0Alive = units.any { it.team == 0 } || buildings.any { it.team == 0 }
            val t1Alive = units.any { it.team == 1 } || buildings.any { it.team == 1 }
            if (!t1Alive) victoryBanner = "Victory! Tribe 2 defeated — keep playing freely."
            else if (!t0Alive) victoryBanner = "Defeat — Tribe 1 fell."
        }
    }

    private fun stepBuildings(dt: Float) {
        for (b in buildings) {
            if (!b.isComplete) continue
            b.workTimer -= dt
            when (b.type) {
                BuildingType.TOWER -> {
                    if (b.workTimer <= 0f) {
                        val wx = (b.tileX + 0.5f) * TILE_SIZE
                        val wy = (b.tileY + 0.5f) * TILE_SIZE
                        val target = findNearestEnemyUnit(b.team, wx, wy, 230f)
                        if (target != null) {
                            b.workTimer = 1.35f
                            spawnProjectile(
                                wx, wy - 12f, target, 260f, 12f,
                                b.team, -b.id, WeaponEffect.NONE, 0, 0xFFFDE047.toInt()
                            )
                        } else {
                            b.workTimer = 0.4f
                        }
                    }
                }
                BuildingType.ARMORY -> {
                    // Auto-forge best weapon (including custom weapons) for unequipped villagers
                    if (b.workTimer <= 0f) {
                        b.workTimer = 4.5f
                        val sp = stock[b.team]
                        val smithPresent = units.any { it.team == b.team && it.job == VillagerJob.SMITH }
                        val candidate = units.firstOrNull { it.team == b.team && it.weaponId == null }
                        if (candidate != null && (smithPresent || aiTeamEnabled(b.team))) {
                            val custom = if (customWeaponsEnabled && customWeapons.isNotEmpty()) {
                                customWeapons.maxByOrNull { it.atkBonus + it.hpBonus / 5 + it.defBonus * 2 }
                            } else null
                            if (custom != null && sp.wood >= custom.woodCost && sp.stone >= custom.stoneCost) {
                                sp.wood -= custom.woodCost
                                sp.stone -= custom.stoneCost
                                equipCustomWeapon(candidate, custom)
                                sound.playForge()
                                addBurst(candidate.x, candidate.y, 28f, custom.effect.colorHex, custom.name)
                            } else if (sp.wood >= 6 && sp.stone >= 4) {
                                sp.wood -= 6
                                sp.stone -= 4
                                candidate.weaponId = "std_spear"
                                candidate.weaponName = "Spear"
                                candidate.atk += 5f
                                candidate.isRanged = true
                                addBurst(candidate.x, candidate.y, 22f, 0xFFE2E8F0.toInt(), "Spear")
                            }
                        }
                    }
                }
                BuildingType.KITCHEN -> {
                    if (b.workTimer <= 0f) {
                        b.workTimer = 3.0f
                        val wx = (b.tileX + 1f) * TILE_SIZE
                        val wy = (b.tileY + 1f) * TILE_SIZE
                        for (u in units) {
                            if (u.team == b.team && dist(u.x, u.y, wx, wy) < 120f) {
                                u.hp = min(u.maxHp, u.hp + 6f)
                                u.morale = min(100f, u.morale + 5f)
                            }
                        }
                    }
                }
                BuildingType.CAMPFIRE -> {
                    if (b.workTimer <= 0f) {
                        b.workTimer = 6.0f
                        // Slowly recruit if room in huts
                        val maxPop = 6 + buildings.count { it.team == b.team && it.type == BuildingType.HUT && it.isComplete } * 4
                        val curPop = units.count { it.team == b.team }
                        if (curPop < maxPop && curPop < 28 && stock[b.team].food >= 12) {
                            stock[b.team].food -= 12
                            val wx = (b.tileX + 1f) * TILE_SIZE + rng.nextFloat() * 18f
                            val wy = (b.tileY + 2f) * TILE_SIZE
                            units.add(
                                UnitEntity(
                                    id = nextId++,
                                    team = b.team,
                                    name = tribalNames[rng.nextInt(tribalNames.size)],
                                    x = wx,
                                    y = wy,
                                    hp = 100f,
                                    maxHp = 100f,
                                    atk = 10f,
                                    def = 2f,
                                    speed = 68f,
                                    job = VillagerJob.GATHERER
                                )
                            )
                        }
                    }
                }
                else -> {}
            }
        }
    }

    private fun equipCustomWeapon(u: UnitEntity, w: CustomWeapon) {
        u.weaponId = w.id
        u.weaponName = w.name
        u.weaponEffect = w.effect
        u.weaponPower = w.effectPower
        u.isRanged = w.base.isRanged
        u.atk += w.atkBonus
        u.def += w.defBonus
        u.speed += w.spdBonus * 2f
        u.maxHp += w.hpBonus
        u.hp = min(u.maxHp, u.hp + w.hpBonus)
    }

    private fun stepUnits(dt: Float) {
        val dead = mutableListOf<Int>()
        for (u in units) {
            u.animPhase += dt * 6f
            if (u.attackCooldown > 0f) u.attackCooldown -= dt
            if (u.stunTimer > 0f) {
                u.stunTimer -= dt
                continue
            }
            if (u.frostTimer > 0f) u.frostTimer -= dt
            if (u.burnTimer > 0f || u.poisonTimer > 0f) {
                u.dotTickTimer -= dt
                if (u.burnTimer > 0f) u.burnTimer -= dt
                if (u.poisonTimer > 0f) u.poisonTimer -= dt
                if (u.dotTickTimer <= 0f) {
                    u.dotTickTimer = 0.7f
                    val dmg = (if (u.burnTimer > 0f) 4f else 0f) + (if (u.poisonTimer > 0f) 3f else 0f)
                    u.hp -= dmg
                    addBurst(u.x, u.y - 8f, 16f, if (u.burnTimer > 0f) 0xFFFB923C.toInt() else 0xFF86EFAC.toInt(), "")
                }
            }
            if (u.hp <= 0f) {
                dead.add(u.id)
                continue
            }

            // DJ morale aura
            if (u.job == VillagerJob.DJ) {
                for (ally in units) {
                    if (ally.team == u.team && ally.id != u.id && dist(ally.x, ally.y, u.x, u.y) < 130f) {
                        ally.morale = min(100f, ally.morale + dt * 4f)
                    }
                }
            }

            // Weather reaction: hide in huts during storm (unless called to arms)
            if (weather == WeatherMode.STORM && !callToArms && u.job != VillagerJob.GUARD) {
                val hut = buildings.firstOrNull { it.team == u.team && it.type == BuildingType.HUT && it.isComplete }
                if (hut != null) {
                    val hx = (hut.tileX + 1f) * TILE_SIZE
                    val hy = (hut.tileY + 1f) * TILE_SIZE
                    if (dist(u.x, u.y, hx, hy) > 36f) {
                        moveToward(u, hx, hy, dt)
                        continue
                    } else {
                        u.shelterBuildingId = hut.id
                        u.hp = min(u.maxHp, u.hp + dt * 1.5f)
                        continue
                    }
                }
            }

            // Combat scan
            val scanRange = if (callToArms || u.job == VillagerJob.GUARD) 240f else 155f
            val enemy = findNearestEnemyUnit(u.team, u.x, u.y, scanRange)
            if (enemy != null) {
                val attackRange = if (u.isRanged) 145f else 34f
                val d = dist(u.x, u.y, enemy.x, enemy.y)
                if (d <= attackRange) {
                    if (u.attackCooldown <= 0f) {
                        u.attackCooldown = if (u.isRanged) 1.05f else 0.8f
                        val eff = if (customWeaponsEnabled) u.weaponEffect else WeaponEffect.NONE
                        if (u.isRanged) {
                            spawnProjectile(
                                u.x, u.y - 6f, enemy, 250f, u.atk,
                                u.team, u.id, eff, u.weaponPower, eff.colorHex
                            )
                        } else {
                            applyHit(u, enemy, u.atk, eff, u.weaponPower)
                        }
                    }
                    continue
                } else if (!u.hasMoveTarget) {
                    moveToward(u, enemy.x, enemy.y, dt)
                    continue
                }
            }

            // Manual move order
            if (u.hasMoveTarget) {
                if (moveToward(u, u.targetX, u.targetY, dt)) {
                    u.hasMoveTarget = false
                }
                continue
            }

            // Job execution
            when (u.job) {
                VillagerJob.BUILDER -> stepBuilder(u, dt)
                VillagerJob.GATHERER -> stepGatherer(u, dt)
                VillagerJob.TRAINER -> stepTrainer(u, dt)
                VillagerJob.SMITH -> stepMoveToBuilding(u, BuildingType.ARMORY, dt)
                VillagerJob.CHEF -> stepMoveToBuilding(u, BuildingType.KITCHEN, dt)
                VillagerJob.DJ -> stepMoveToBuilding(u, BuildingType.CAMPFIRE, dt)
                else -> {}
            }
        }
        if (dead.isNotEmpty()) {
            // No item drop on death (per user request)
            units.removeAll { it.id in dead }
        }
    }

    private fun stepBuilder(u: UnitEntity, dt: Float) {
        val site = buildings.firstOrNull { it.team == u.team && !it.isComplete }
        if (site == null) {
            stepGatherer(u, dt)
            return
        }
        val bx = (site.tileX + site.type.sizeTiles * 0.5f) * TILE_SIZE
        val by = (site.tileY + site.type.sizeTiles * 0.5f) * TILE_SIZE
        if (dist(u.x, u.y, bx, by) > 48f) {
            moveToward(u, bx, by, dt)
        } else {
            site.progress = min(1f, site.progress + dt * 0.22f)
            site.hp = min(site.maxHp, (site.maxHp * site.progress).toInt().coerceAtLeast(25))
            if (site.isComplete) sound.playBuild()
        }
    }

    private fun stepGatherer(u: UnitEntity, dt: Float) {
        val home = buildings.firstOrNull { it.team == u.team && it.type == BuildingType.CAMPFIRE }
        if (u.carryAmount >= 6 && home != null) {
            val hx = (home.tileX + 1f) * TILE_SIZE
            val hy = (home.tileY + 1f) * TILE_SIZE
            if (dist(u.x, u.y, hx, hy) > 42f) {
                moveToward(u, hx, hy, dt)
            } else {
                val sp = stock[u.team]
                when (u.carryType) {
                    ResourceType.FOOD, ResourceType.MEAT -> sp.food += u.carryAmount
                    ResourceType.WOOD -> sp.wood += u.carryAmount
                    ResourceType.STONE -> sp.stone += u.carryAmount
                    null -> {}
                }
                u.carryAmount = 0
                u.carryType = null
                u.targetResourceId = -1
            }
            return
        }
        val node = resources.firstOrNull { it.id == u.targetResourceId && it.amount > 0 }
            ?: resources.filter { it.amount > 0 }.minByOrNull { dist(u.x, u.y, it.tileX * TILE_SIZE, it.tileY * TILE_SIZE) }
        if (node == null) return
        u.targetResourceId = node.id
        val nx = (node.tileX + 0.5f) * TILE_SIZE
        val ny = (node.tileY + 0.5f) * TILE_SIZE
        if (dist(u.x, u.y, nx, ny) > 36f) {
            moveToward(u, nx, ny, dt)
        } else {
            u.workRateTick(node, dt)
        }
    }

    private fun UnitEntity.workRateTick(node: ResourceNode, dt: Float) {
        trainTimer += dt
        if (trainTimer >= 0.7f) {
            trainTimer = 0f
            val take = min(2, node.amount)
            node.amount -= take
            carryType = node.type
            carryAmount += take
            if (node.amount <= 0) {
                node.cooldown = node.type.regenSec
            }
        }
    }

    private fun stepTrainer(u: UnitEntity, dt: Float) {
        val gym = buildings.firstOrNull { it.team == u.team && (it.type == BuildingType.GYM || it.type == BuildingType.RANGE) && it.isComplete }
        if (gym == null) {
            stepGatherer(u, dt)
            return
        }
        val gx = (gym.tileX + 1f) * TILE_SIZE
        val gy = (gym.tileY + 1f) * TILE_SIZE
        if (dist(u.x, u.y, gx, gy) > 42f) {
            moveToward(u, gx, gy, dt)
        } else {
            u.trainTimer += dt
            if (u.trainTimer >= 2.2f) {
                u.trainTimer = 0f
                u.maxHp = min(220f, u.maxHp + 8f)
                u.hp = min(u.maxHp, u.hp + 8f)
                u.atk = min(38f, u.atk + 1.5f)
                u.def = min(14f, u.def + 0.5f)
                addBurst(u.x, u.y - 10f, 18f, 0xFF86EFAC.toInt(), "+STAT")
                if (u.maxHp >= 180f && u.atk >= 22f) {
                    u.job = VillagerJob.GUARD
                }
            }
        }
    }

    private fun stepMoveToBuilding(u: UnitEntity, type: BuildingType, dt: Float) {
        val b = buildings.firstOrNull { it.team == u.team && it.type == type && it.isComplete } ?: return
        val bx = (b.tileX + 1f) * TILE_SIZE
        val by = (b.tileY + 1f) * TILE_SIZE
        if (dist(u.x, u.y, bx, by) > 46f) moveToward(u, bx, by, dt)
    }

    private fun executeJobImmediately(u: UnitEntity) {
        when (u.job) {
            VillagerJob.BUILDER -> buildings.firstOrNull { it.team == u.team && !it.isComplete }?.let {
                u.targetX = (it.tileX + 1f) * TILE_SIZE
                u.targetY = (it.tileY + 1f) * TILE_SIZE
                u.hasMoveTarget = true
            }
            VillagerJob.TRAINER -> buildings.firstOrNull { it.team == u.team && (it.type == BuildingType.GYM || it.type == BuildingType.RANGE) }?.let {
                u.targetX = (it.tileX + 1f) * TILE_SIZE
                u.targetY = (it.tileY + 1f) * TILE_SIZE
                u.hasMoveTarget = true
            }
            VillagerJob.SMITH -> buildings.firstOrNull { it.team == u.team && it.type == BuildingType.ARMORY }?.let {
                u.targetX = (it.tileX + 1f) * TILE_SIZE
                u.targetY = (it.tileY + 1f) * TILE_SIZE
                u.hasMoveTarget = true
            }
            VillagerJob.CHEF -> buildings.firstOrNull { it.team == u.team && it.type == BuildingType.KITCHEN }?.let {
                u.targetX = (it.tileX + 1f) * TILE_SIZE
                u.targetY = (it.tileY + 1f) * TILE_SIZE
                u.hasMoveTarget = true
            }
            else -> {}
        }
    }

    private fun spawnProjectile(
        sx: Float, sy: Float, target: UnitEntity, speed: Float, damage: Float,
        team: Int, attackerId: Int, effect: WeaponEffect, power: Int, color: Int
    ) {
        if (projectiles.size >= MAX_PROJECTILES) return
        projectiles.add(
            Projectile(
                x = sx, y = sy, startX = sx, startY = sy,
                targetUnitId = target.id, endX = target.x, endY = target.y,
                speed = speed, progress = 0f, color = color, effect = effect,
                damage = damage, attackerTeam = team, attackerId = attackerId, effectPower = power
            )
        )
    }

    private fun stepProjectiles(dt: Float) {
        val it = projectiles.iterator()
        while (it.hasNext()) {
            val p = it.next()
            val target = units.firstOrNull { u -> u.id == p.targetUnitId }
            if (target != null) {
                p.endX = target.x
                p.endY = target.y
            }
            val totalDist = max(16f, dist(p.startX, p.startY, p.endX, p.endY))
            p.progress += (p.speed * dt) / totalDist
            if (p.progress >= 1f) {
                if (target != null) {
                    val attacker = units.firstOrNull { u -> u.id == p.attackerId }
                    applyHit(attacker, target, p.damage, p.effect, p.effectPower)
                }
                it.remove()
            }
        }
    }

    private fun applyHit(attacker: UnitEntity?, target: UnitEntity, rawDamage: Float, effect: WeaponEffect, power: Int) {
        var dmg = max(2f, rawDamage - target.def)
        if (effect == WeaponEffect.CRIT && rng.nextFloat() < 0.25f) {
            dmg *= 1.65f
            addBurst(target.x, target.y - 12f, 24f, effect.colorHex, "CRIT!")
        }
        target.hp -= dmg
        sound.playHit()

        when (effect) {
            WeaponEffect.STUN -> if (rng.nextFloat() < 0.28f) {
                target.stunTimer = 1.2f
                addBurst(target.x, target.y - 10f, 22f, effect.colorHex, "STUN")
            }
            WeaponEffect.FLAME -> {
                target.burnTimer = 3.2f
                addBurst(target.x, target.y - 8f, 22f, effect.colorHex, "")
            }
            WeaponEffect.FROST -> {
                target.frostTimer = 2.8f
                addBurst(target.x, target.y - 8f, 20f, effect.colorHex, "")
            }
            WeaponEffect.POISON -> {
                target.poisonTimer = 3.5f
                addBurst(target.x, target.y - 8f, 20f, effect.colorHex, "")
            }
            WeaponEffect.LIFESTEAL -> if (attacker != null) {
                attacker.hp = min(attacker.maxHp, attacker.hp + max(2f, dmg * 0.3f))
            }
            else -> {}
        }
    }

    private fun addBurst(x: Float, y: Float, maxR: Float, color: Int, label: String) {
        if (bursts.size >= MAX_BURSTS) bursts.removeAt(0)
        bursts.add(FxBurst(x, y, 4f, maxR, 0.55f, 0.55f, color, label))
    }

    private fun moveToward(u: UnitEntity, tx: Float, ty: Float, dt: Float): Boolean {
        val dx = tx - u.x
        val dy = ty - u.y
        val d = hypot(dx, dy)
        if (d < 8f) return true
        val frostMul = if (u.frostTimer > 0f) 0.55f else 1f
        val weatherMul = if (weather == WeatherMode.RAIN) 0.9f else if (weather == WeatherMode.STORM) 0.8f else 1f
        val step = u.speed * frostMul * weatherMul * dt
        val nx = (u.x + dx / d * min(step, d)).coerceIn(TILE_SIZE, (mapWidth - 1) * TILE_SIZE)
        val ny = (u.y + dy / d * min(step, d)).coerceIn(TILE_SIZE, (mapHeight - 1) * TILE_SIZE)
        if (isWalkableTile((nx / TILE_SIZE).toInt(), (ny / TILE_SIZE).toInt())) {
            u.x = nx
            u.y = ny
        }
        return d <= step + 8f
    }

    private fun findNearestEnemyUnit(team: Int, wx: Float, wy: Float, range: Float): UnitEntity? {
        var best: UnitEntity? = null
        var bestD = range
        for (u in units) {
            if (u.team == team) continue
            val d = dist(wx, wy, u.x, u.y)
            if (d < bestD) {
                bestD = d
                best = u
            }
        }
        return best
    }

    private fun aiTeamEnabled(team: Int): Boolean = if (team == 0) aiTeam0 else aiTeam1

    private fun runAi(team: Int) {
        val home = buildings.firstOrNull { it.team == team && it.type == BuildingType.CAMPFIRE } ?: return
        val myUnits = units.filter { it.team == team }
        if (myUnits.isEmpty()) return

        // 1. Deduplicated smart building expansion (at most 1 of Kitchen/Armory/Gym/Range)
        val neededOrder = listOf(
            BuildingType.HUT to 2,
            BuildingType.KITCHEN to 1,
            BuildingType.ARMORY to 1,
            BuildingType.GYM to 1,
            BuildingType.RANGE to 1,
            BuildingType.TOWER to 1
        )
        for ((type, cap) in neededOrder) {
            val count = buildings.count { it.team == team && it.type == type }
            if (count < cap && canAfford(team, type)) {
                val tx = findBuildSpotNear(team, type, home.tileX, home.tileY)
                if (tx != null) {
                    placeBuilding(type, tx.first, tx.second, team)
                    break
                }
            }
        }

        // 2. Auto-assign idle/gatherer villagers to vacant jobs
        val hasArmory = buildings.any { it.team == team && it.type == BuildingType.ARMORY && it.isComplete }
        val hasKitchen = buildings.any { it.team == team && it.type == BuildingType.KITCHEN && it.isComplete }
        val hasGym = buildings.any { it.team == team && (it.type == BuildingType.GYM || it.type == BuildingType.RANGE) && it.isComplete }

        if (hasArmory && myUnits.none { it.job == VillagerJob.SMITH }) {
            myUnits.firstOrNull { it.job == VillagerJob.GATHERER || it.job == VillagerJob.IDLE }?.job = VillagerJob.SMITH
        }
        if (hasKitchen && myUnits.none { it.job == VillagerJob.CHEF }) {
            myUnits.firstOrNull { it.job == VillagerJob.GATHERER || it.job == VillagerJob.IDLE }?.job = VillagerJob.CHEF
        }
        // Only 1-2 villagers at a time in Gym
        val trainers = myUnits.count { it.job == VillagerJob.TRAINER }
        if (hasGym && trainers < 2) {
            myUnits.firstOrNull { (it.job == VillagerJob.GATHERER || it.job == VillagerJob.IDLE) && it.maxHp < 180f }
                ?.job = VillagerJob.TRAINER
        }
        // Ensure at least 1 builder
        if (myUnits.none { it.job == VillagerJob.BUILDER }) {
            myUnits.firstOrNull { it.job == VillagerJob.IDLE }?.job = VillagerJob.BUILDER
        }
    }

    private fun canAfford(team: Int, type: BuildingType): Boolean {
        val sp = stock[team]
        return sp.food >= type.foodCost && sp.wood >= type.woodCost && sp.stone >= type.stoneCost
    }

    private fun findBuildSpotNear(team: Int, type: BuildingType, cx: Int, cy: Int): Pair<Int, Int>? {
        for (radius in 3..9) {
            for (dy in -radius..radius) {
                for (dx in -radius..radius) {
                    val tx = cx + dx
                    val ty = cy + dy
                    if (canPlaceBuilding(type, tx, ty, team)) return tx to ty
                }
            }
        }
        return null
    }

    private fun updateFog() {
        for (i in fog.indices) {
            if (fog[i].toInt() == 2) fog[i] = 1
        }
        for (u in units) {
            if (u.team != localTeam) continue
            reveal((u.x / TILE_SIZE).toInt(), (u.y / TILE_SIZE).toInt(), 7)
        }
        for (b in buildings) {
            if (b.team != localTeam) continue
            reveal(b.tileX + b.type.sizeTiles / 2, b.tileY + b.type.sizeTiles / 2, 8)
        }
    }

    private fun reveal(cx: Int, cy: Int, r: Int) {
        val r2 = r * r
        val minY = max(0, cy - r)
        val maxY = min(mapHeight - 1, cy + r)
        val minX = max(0, cx - r)
        val maxX = min(mapWidth - 1, cx + r)
        for (y in minY..maxY) {
            val dy = y - cy
            for (x in minX..maxX) {
                val dx = x - cx
                if (dx * dx + dy * dy <= r2) {
                    fog[y * mapWidth + x] = 2
                }
            }
        }
    }

    fun exportSnapshot(label: String): JSONObject = synchronized(lock) {
        JSONObject().apply {
            put("label", label)
            put("timestamp", System.currentTimeMillis())
            put("mapName", mapName)
            put("mapWidth", mapWidth)
            put("mapHeight", mapHeight)
            put("mapTheme", mapTheme.name)
            put("villagerCount", units.count { it.team == localTeam })
            put("food0", stock[0].food)
            put("wood0", stock[0].wood)
            put("stone0", stock[0].stone)
            put("food1", stock[1].food)
            put("wood1", stock[1].wood)
            put("stone1", stock[1].stone)
            put("weather", weather.name)
            val tArr = JSONArray()
            for (t in tiles) tArr.put(t)
            put("tiles", tArr)
            val uArr = JSONArray()
            for (u in units) {
                uArr.put(JSONObject().apply {
                    put("id", u.id); put("team", u.team); put("name", u.name)
                    put("x", u.x.toDouble()); put("y", u.y.toDouble())
                    put("hp", u.hp.toDouble()); put("maxHp", u.maxHp.toDouble())
                    put("atk", u.atk.toDouble()); put("def", u.def.toDouble())
                    put("speed", u.speed.toDouble()); put("job", u.job.name)
                    put("wName", u.weaponName ?: ""); put("wEff", u.weaponEffect.name)
                })
            }
            put("units", uArr)
            val bArr = JSONArray()
            for (b in buildings) {
                bArr.put(JSONObject().apply {
                    put("id", b.id); put("team", b.team); put("type", b.type.name)
                    put("tx", b.tileX); put("ty", b.tileY); put("hp", b.hp); put("prog", b.progress.toDouble())
                })
            }
            put("buildings", bArr)
        }
    }

    fun loadSnapshot(o: JSONObject) = synchronized(lock) {
        mapName = o.optString("mapName", "Loaded Save")
        mapWidth = o.optInt("mapWidth", 56)
        mapHeight = o.optInt("mapHeight", 56)
        mapTheme = MapTheme.fromName(o.optString("mapTheme", "meadow"))
        val tArr = o.optJSONArray("tiles")
        tiles = IntArray(mapWidth * mapHeight)
        if (tArr != null) {
            for (i in 0 until min(tArr.length(), tiles.size)) tiles[i] = tArr.optInt(i, 0)
        }
        fog = ByteArray(mapWidth * mapHeight)
        stock[0] = Stockpile(o.optInt("food0", 40), o.optInt("wood0", 55), o.optInt("stone0", 35))
        stock[1] = Stockpile(o.optInt("food1", 40), o.optInt("wood1", 55), o.optInt("stone1", 35))
        weather = WeatherMode.entries.firstOrNull { it.name == o.optString("weather") } ?: WeatherMode.CLEAR
        units.clear()
        o.optJSONArray("units")?.let { arr ->
            for (i in 0 until arr.length()) {
                val uo = arr.getJSONObject(i)
                val wName = uo.optString("wName", "").ifEmpty { null }
                units.add(
                    UnitEntity(
                        id = uo.optInt("id", nextId++),
                        team = uo.optInt("team", 0),
                        name = uo.optString("name", "Villager"),
                        x = uo.optDouble("x", 256.0).toFloat(),
                        y = uo.optDouble("y", 256.0).toFloat(),
                        hp = uo.optDouble("hp", 100.0).toFloat(),
                        maxHp = uo.optDouble("maxHp", 100.0).toFloat(),
                        atk = uo.optDouble("atk", 10.0).toFloat(),
                        def = uo.optDouble("def", 2.0).toFloat(),
                        speed = uo.optDouble("speed", 68.0).toFloat(),
                        job = VillagerJob.entries.firstOrNull { it.name == uo.optString("job") } ?: VillagerJob.IDLE,
                        weaponId = wName,
                        weaponName = wName,
                        weaponEffect = WeaponEffect.fromName(uo.optString("wEff", "none"))
                    )
                )
            }
        }
        buildings.clear()
        o.optJSONArray("buildings")?.let { arr ->
            for (i in 0 until arr.length()) {
                val bo = arr.getJSONObject(i)
                val bt = BuildingType.entries.firstOrNull { it.name == bo.optString("type") } ?: BuildingType.HUT
                buildings.add(
                    Building(
                        id = bo.optInt("id", nextId++),
                        team = bo.optInt("team", 0),
                        type = bt,
                        tileX = bo.optInt("tx", 8),
                        tileY = bo.optInt("ty", 8),
                        hp = bo.optInt("hp", bt.maxHp),
                        maxHp = bt.maxHp,
                        progress = bo.optDouble("prog", 1.0).toFloat()
                    )
                )
            }
        }
        updateFog()
    }

    private fun dist(x1: Float, y1: Float, x2: Float, y2: Float): Float = hypot(x2 - x1, y2 - y1)
}
