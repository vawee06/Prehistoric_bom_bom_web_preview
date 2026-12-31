package com.prehistorictribes.nativeapp.render

import android.content.Context
import android.graphics.*
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.SurfaceHolder
import android.view.SurfaceView
import com.prehistorictribes.nativeapp.model.*
import com.prehistorictribes.nativeapp.sim.GameEngine
import kotlin.math.*

/**
 * Hardware-backed dedicated-thread SurfaceView renderer.
 * Viewport-culled, zero per-frame allocations in hot loops, and supports pan, pinch-zoom,
 * drag-box multi-select, and double-tap confirmation.
 */
class GameRenderer(
    context: Context,
    private val engine: GameEngine,
    private val onSelectionChanged: () -> Unit
) : SurfaceView(context), SurfaceHolder.Callback, Runnable {

    private var thread: Thread? = null
    @Volatile private var running = false

    // Camera state
    var camX = 120f
    var camY = 120f
    var zoom = 1.25f

    // Real HD sprites (decoded once into compact cached Bitmaps)
    private val sprites = SpriteLibrary(context)
    private val spritePaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val dstRect = RectF()

    // Pre-allocated paints (zero GC churn per frame)
    private val tilePaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val fogPaint = Paint()
    private val entityPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = 11f
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        textAlign = Paint.Align.CENTER
    }
    private val rainPaint = Paint().apply {
        color = 0x88BAE6FD.toInt()
        strokeWidth = 2f
    }
    private val boxPaint = Paint().apply {
        color = 0x3386EFAC
        style = Paint.Style.FILL
    }
    private val boxStroke = Paint().apply {
        color = 0xFF86EFAC.toInt()
        style = Paint.Style.STROKE
        strokeWidth = 2f
    }

    // Gesture state
    private var hoverWorldX = 0f
    private var hoverWorldY = 0f
    private var draggingBox = false
    private var boxStartX = 0f
    private var boxStartY = 0f
    private var boxEndX = 0f
    private var boxEndY = 0f

    private val scaleDetector = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(detector: ScaleGestureDetector): Boolean {
            zoom = (zoom * detector.scaleFactor).coerceIn(0.65f, 2.4f)
            return true
        }
    })

    private val gestureDetector = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent): Boolean = true

        override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
            val wx = screenToWorldX(e.x)
            val wy = screenToWorldY(e.y)
            hoverWorldX = wx
            hoverWorldY = wy
            handleTap(wx, wy)
            return true
        }

        override fun onDoubleTap(e: MotionEvent): Boolean {
            val wx = screenToWorldX(e.x)
            val wy = screenToWorldY(e.y)
            hoverWorldX = wx
            hoverWorldY = wy
            val pending = engine.pendingBuildType
            if (pending != null) {
                engine.placeBuilding(
                    pending,
                    (wx / GameEngine.TILE_SIZE).toInt(),
                    (wy / GameEngine.TILE_SIZE).toInt(),
                    engine.localTeam
                )
                return true
            }
            if (engine.pendingCallToArms) {
                engine.triggerCallToArms(wx, wy)
                return true
            }
            handleTap(wx, wy)
            return true
        }

        override fun onLongPress(e: MotionEvent) {
            draggingBox = true
            boxStartX = e.x
            boxStartY = e.y
            boxEndX = e.x
            boxEndY = e.y
        }

        override fun onScroll(e1: MotionEvent?, e2: MotionEvent, distX: Float, distY: Float): Boolean {
            if (draggingBox) {
                boxEndX = e2.x
                boxEndY = e2.y
                return true
            }
            camX += distX / zoom
            camY += distY / zoom
            clampCamera()
            return true
        }
    })

    init {
        holder.addCallback(this)
    }

    fun focusOn(worldX: Float, worldY: Float) {
        camX = worldX - (width / 2f) / zoom
        camY = worldY - (height / 2f) / zoom
        clampCamera()
    }

    fun focusOnLocalBase() {
        val home = synchronized(engine.lock) {
            engine.buildings.firstOrNull { it.team == engine.localTeam && it.type == BuildingType.CAMPFIRE }
        }
        if (home != null) {
            focusOn((home.tileX + 1f) * GameEngine.TILE_SIZE, (home.tileY + 1f) * GameEngine.TILE_SIZE)
        }
    }

    private fun clampCamera() {
        val maxW = engine.mapWidth * GameEngine.TILE_SIZE
        val maxH = engine.mapHeight * GameEngine.TILE_SIZE
        camX = camX.coerceIn(-120f, max(0f, maxW - 120f))
        camY = camY.coerceIn(-120f, max(0f, maxH - 120f))
    }

    private fun screenToWorldX(sx: Float) = camX + sx / zoom
    private fun screenToWorldY(sy: Float) = camY + sy / zoom

    private fun handleTap(wx: Float, wy: Float) {
        val pending = engine.pendingBuildType
        if (pending != null) {
            engine.placeBuilding(
                pending,
                (wx / GameEngine.TILE_SIZE).toInt(),
                (wy / GameEngine.TILE_SIZE).toInt(),
                engine.localTeam
            )
            onSelectionChanged()
            return
        }
        if (engine.pendingCallToArms) {
            engine.triggerCallToArms(wx, wy)
            onSelectionChanged()
            return
        }

        synchronized(engine.lock) {
            val hit = engine.units.firstOrNull {
                it.team == engine.localTeam && hypot(it.x - wx, it.y - wy) < 22f
            }
            if (hit != null) {
                for (u in engine.units) u.selected = false
                hit.selected = true
                onSelectionChanged()
                return
            }
            if (engine.units.any { it.team == engine.localTeam && it.selected }) {
                engine.orderUnitsTo(wx, wy)
            }
        }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        scaleDetector.onTouchEvent(event)
        if (draggingBox && event.actionMasked == MotionEvent.ACTION_MOVE) {
            boxEndX = event.x
            boxEndY = event.y
            return true
        }
        if (draggingBox && (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL)) {
            val x0 = screenToWorldX(min(boxStartX, boxEndX))
            val y0 = screenToWorldY(min(boxStartY, boxEndY))
            val x1 = screenToWorldX(max(boxStartX, boxEndX))
            val y1 = screenToWorldY(max(boxStartY, boxEndY))
            synchronized(engine.lock) {
                for (u in engine.units) {
                    u.selected = u.team == engine.localTeam && u.x in x0..x1 && u.y in y0..y1
                }
            }
            draggingBox = false
            onSelectionChanged()
            return true
        }
        return gestureDetector.onTouchEvent(event) || super.onTouchEvent(event)
    }

    override fun surfaceCreated(holder: SurfaceHolder) {
        sprites.loadAll()
        running = true
        focusOnLocalBase()
        thread = Thread(this, "PT-RenderLoop").also { it.start() }
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        clampCamera()
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        running = false
        try {
            thread?.join(600)
        } catch (_: InterruptedException) {
        }
        thread = null
    }

    override fun run() {
        var lastNs = System.nanoTime()
        while (running) {
            val now = System.nanoTime()
            val dt = ((now - lastNs) / 1_000_000_000f).coerceIn(0.001f, 0.05f)
            lastNs = now

            engine.step(dt)

            val canvas = try {
                holder.lockCanvas()
            } catch (_: Throwable) {
                null
            }
            if (canvas != null) {
                try {
                    drawFrame(canvas)
                } finally {
                    try {
                        holder.unlockCanvasAndPost(canvas)
                    } catch (_: Throwable) {
                    }
                }
            }
            // Pace smoothly (~60 FPS)
            val frameMs = (System.nanoTime() - now) / 1_000_000L
            if (frameMs < 16L) {
                try {
                    Thread.sleep(16L - frameMs)
                } catch (_: InterruptedException) {
                }
            }
        }
    }

    private fun drawFrame(canvas: Canvas) {
        val w = canvas.width.toFloat()
        val h = canvas.height.toFloat()
        canvas.drawColor(0xFF1A140F.toInt())

        canvas.save()
        canvas.scale(zoom, zoom)
        canvas.translate(-camX, -camY)

        val ts = GameEngine.TILE_SIZE
        val minTx = max(0, (camX / ts).toInt() - 1)
        val maxTx = min(engine.mapWidth - 1, ((camX + w / zoom) / ts).toInt() + 1)
        val minTy = max(0, (camY / ts).toInt() - 1)
        val maxTy = min(engine.mapHeight - 1, ((camY + h / zoom) / ts).toInt() + 1)

        synchronized(engine.lock) {
            // 1. Tilemap (viewport culled with real HD ground textures)
            for (ty in minTy..maxTy) {
                for (tx in minTx..maxTx) {
                    val fog = engine.getFog(tx, ty)
                    val left = tx * ts
                    val top = ty * ts
                    if (fog == FogState.UNEXPLORED) {
                        fogPaint.color = 0xFF14110E.toInt()
                        canvas.drawRect(left, top, left + ts + 0.5f, top + ts + 0.5f, fogPaint)
                        continue
                    }
                    val tile = engine.getTile(tx, ty)
                    val bmp = when (tile) {
                        TileType.GRASS -> sprites.groundTileGrass()
                        TileType.FOREST -> sprites.groundTileForest()
                        TileType.SAND -> sprites.groundTileSand()
                        TileType.ROCK -> sprites.groundTileRock()
                        TileType.WATER -> sprites.groundTileWater()
                        TileType.SNOW -> null
                    }
                    if (bmp != null) {
                        dstRect.set(left, top, left + ts + 0.5f, top + ts + 0.5f)
                        canvas.drawBitmap(bmp, null, dstRect, tilePaint)
                        if (tile == TileType.WATER && ((tx + ty + (engine.gameTime * 1.6f).toInt()) % 3 == 0)) {
                            fogPaint.color = 0x2660A5FA
                            canvas.drawRect(left, top, left + ts + 0.5f, top + ts + 0.5f, fogPaint)
                        }
                    } else {
                        tilePaint.color = when (tile) {
                            TileType.GRASS -> if ((tx + ty) % 2 == 0) 0xFF5D8C3E.toInt() else 0xFF548037.toInt()
                            TileType.FOREST -> 0xFF3E692A.toInt()
                            TileType.SAND -> if ((tx + ty) % 2 == 0) 0xFFD4B475.toInt() else 0xFFC7A666.toInt()
                            TileType.WATER -> if (((tx + ty + (engine.gameTime * 1.5f).toInt()) % 2) == 0) 0xFF2B6CB0.toInt() else 0xFF3182CE.toInt()
                            TileType.ROCK -> 0xFF6B7280.toInt()
                            TileType.SNOW -> if ((tx + ty) % 2 == 0) 0xFFE2E8F0.toInt() else 0xFFCBD5E1.toInt()
                        }
                        canvas.drawRect(left, top, left + ts + 0.5f, top + ts + 0.5f, tilePaint)
                    }
                    if (fog == FogState.EXPLORED) {
                        fogPaint.color = 0x7714110E
                        canvas.drawRect(left, top, left + ts + 0.5f, top + ts + 0.5f, fogPaint)
                    }
                }
            }

            // 2. Resources (real HD sprites + depletion cooldown timer)
            spritePaint.colorFilter = null
            for (r in engine.resources) {
                if (r.tileX !in minTx..maxTx || r.tileY !in minTy..maxTy) continue
                if (engine.getFog(r.tileX, r.tileY) == FogState.UNEXPLORED) continue
                val cx = (r.tileX + 0.5f) * ts
                val cy = (r.tileY + 0.5f) * ts
                if (r.amount <= 0) {
                    entityPaint.color = 0xAA3F3F46.toInt()
                    canvas.drawCircle(cx, cy, 9f, entityPaint)
                    textPaint.color = 0xFFFDE68A.toInt()
                    canvas.drawText("${r.cooldown.toInt()}s", cx, cy + 4f, textPaint)
                } else {
                    val bmp = sprites.resource(r.type)
                    if (bmp != null) {
                        dstRect.set(cx - 14f, cy - 14f, cx + 14f, cy + 14f)
                        canvas.drawBitmap(bmp, null, dstRect, spritePaint)
                    } else {
                        entityPaint.color = when (r.type) {
                            ResourceType.FOOD -> 0xFFDC2626.toInt()
                            ResourceType.WOOD -> 0xFF166534.toInt()
                            ResourceType.STONE -> 0xFF94A3B8.toInt()
                            ResourceType.MEAT -> 0xFF92400E.toInt()
                        }
                        canvas.drawCircle(cx, cy, 10f, entityPaint)
                    }
                }
            }

            // 3. Buildings (real HD sprites with team badge + progress/HP bar)
            for (b in engine.buildings) {
                if (b.tileX + 2 < minTx || b.tileX > maxTx || b.tileY + 2 < minTy || b.tileY > maxTy) continue
                if (engine.getFog(b.tileX, b.tileY) == FogState.UNEXPLORED && b.team != engine.localTeam) continue
                val sz = b.type.sizeTiles * ts
                val bx = b.tileX * ts
                val by = b.tileY * ts
                val teamColor = if (b.team == 0) 0xFF3B82F6.toInt() else 0xFFEF4444.toInt()

                // Subtle ground shadow + team ring
                entityPaint.color = 0x44000000
                canvas.drawOval(bx + 4f, by + sz - 12f, bx + sz - 4f, by + sz + 2f, entityPaint)
                strokePaint.color = teamColor
                strokePaint.strokeWidth = 2f
                canvas.drawRoundRect(bx + 2f, by + 2f, bx + sz - 2f, by + sz - 2f, 8f, 8f, strokePaint)

                val bmp = sprites.building(b.type)
                if (bmp != null) {
                    spritePaint.alpha = if (b.isComplete) 255 else 155
                    spritePaint.colorFilter = if (b.isComplete) null else sprites.buildGhostFilter
                    dstRect.set(bx - 4f, by - 10f, bx + sz + 4f, by + sz + 2f)
                    canvas.drawBitmap(bmp, null, dstRect, spritePaint)
                    spritePaint.alpha = 255
                    spritePaint.colorFilter = null
                } else {
                    entityPaint.color = if (b.isComplete) teamColor else 0xAA92400E.toInt()
                    canvas.drawRoundRect(bx + 3f, by + 3f, bx + sz - 3f, by + sz - 3f, 8f, 8f, entityPaint)
                    textPaint.color = Color.WHITE
                    canvas.drawText(b.type.shortLabel, bx + sz / 2f, by + sz / 2f + 4f, textPaint)
                }

                // Building HP / progress bar
                val frac = (if (b.isComplete) b.hp.toFloat() / b.maxHp else b.progress).coerceIn(0f, 1f)
                entityPaint.color = 0xFF111827.toInt()
                canvas.drawRect(bx + 4f, by - 12f, bx + sz - 4f, by - 7f, entityPaint)
                entityPaint.color = if (b.isComplete) (if (b.team == 0) 0xFF4ADE80.toInt() else 0xFFF87171.toInt()) else 0xFFFACC15.toInt()
                canvas.drawRect(bx + 4f, by - 12f, bx + 4f + (sz - 8f) * frac, by - 7f, entityPaint)
            }

            // 4. Units (real HD villager portraits + weapon sprites + HP bars on BOTH teams)
            for (u in engine.units) {
                val tx = (u.x / ts).toInt()
                val ty = (u.y / ts).toInt()
                if (tx !in minTx..maxTx || ty !in minTy..maxTy) continue
                if (u.team != engine.localTeam && engine.getFog(tx, ty) != FogState.VISIBLE) continue

                val bob = sin(u.animPhase) * 1.8f
                // Ground shadow
                entityPaint.color = 0x55000000
                canvas.drawOval(u.x - 10f, u.y + 6f, u.x + 10f, u.y + 13f, entityPaint)

                // Selection ring
                if (u.selected) {
                    strokePaint.color = 0xFF86EFAC.toInt()
                    strokePaint.strokeWidth = 2.6f
                    canvas.drawCircle(u.x, u.y + 2f, 15f, strokePaint)
                }
                // Status aura (flame/frost/stun/poison)
                if (u.burnTimer > 0f || u.frostTimer > 0f || u.stunTimer > 0f || u.poisonTimer > 0f) {
                    entityPaint.color = when {
                        u.stunTimer > 0f -> 0x66FDE047
                        u.burnTimer > 0f -> 0x66FB923C
                        u.frostTimer > 0f -> 0x6667E8F9
                        else -> 0x6686EFAC
                    }
                    canvas.drawCircle(u.x, u.y + bob, 16f, entityPaint)
                }

                // Team ring under villager
                strokePaint.color = if (u.team == 0) 0xFF3B82F6.toInt() else 0xFFEF4444.toInt()
                strokePaint.strokeWidth = 2f
                canvas.drawCircle(u.x, u.y + 5f, 11f, strokePaint)

                val bmp = sprites.villager(u.id, u.weaponId != null)
                if (bmp != null) {
                    spritePaint.colorFilter = if (u.team == 0) sprites.team0TintFilter else sprites.team1TintFilter
                    dstRect.set(u.x - 13f, u.y - 16f + bob, u.x + 13f, u.y + 10f + bob)
                    canvas.drawBitmap(bmp, null, dstRect, spritePaint)
                    spritePaint.colorFilter = null
                } else {
                    entityPaint.color = if (u.team == 0) 0xFF3B82F6.toInt() else 0xFFEF4444.toInt()
                    canvas.drawCircle(u.x, u.y + bob, 9f, entityPaint)
                    entityPaint.color = 0xFFFDE68A.toInt()
                    canvas.drawCircle(u.x, u.y - 6f + bob, 5f, entityPaint)
                }

                // Real weapon sprite + effect glow when armed
                if (u.weaponId != null) {
                    val wBmp = sprites.weapon(if (u.isRanged) WeaponBase.SPEAR else WeaponBase.CLUB)
                    if (wBmp != null) {
                        if (u.weaponEffect != WeaponEffect.NONE) {
                            entityPaint.color = (u.weaponEffect.colorHex and 0x00FFFFFF) or (0x66 shl 24)
                            canvas.drawCircle(u.x + 11f, u.y - 2f + bob, 6.5f, entityPaint)
                        }
                        dstRect.set(u.x + 4f, u.y - 12f + bob, u.x + 19f, u.y + 4f + bob)
                        canvas.drawBitmap(wBmp, null, dstRect, spritePaint)
                    } else {
                        entityPaint.color = u.weaponEffect.colorHex
                        canvas.drawCircle(u.x + 9f, u.y - 1f + bob, 3.8f, entityPaint)
                    }
                }

                // HP bar for BOTH teams
                val hpFrac = (u.hp / u.maxHp).coerceIn(0f, 1f)
                entityPaint.color = 0xFF111827.toInt()
                canvas.drawRect(u.x - 11f, u.y - 22f, u.x + 11f, u.y - 18f, entityPaint)
                entityPaint.color = if (u.team == 0) 0xFF4ADE80.toInt() else 0xFFF87171.toInt()
                canvas.drawRect(u.x - 11f, u.y - 22f, u.x - 11f + 22f * hpFrac, u.y - 18f, entityPaint)
            }

            // 5. Projectiles (real spear sprite rotated along parabolic arc)
            for (p in engine.projectiles) {
                val t = p.progress.coerceIn(0f, 1f)
                val px = p.startX + (p.endX - p.startX) * t
                val py = p.startY + (p.endY - p.startY) * t - sin(t * PI.toFloat()) * 22f
                val wBmp = sprites.weapon(WeaponBase.SPEAR)
                if (wBmp != null) {
                    val angle = Math.toDegrees(atan2((p.endY - p.startY).toDouble(), (p.endX - p.startX).toDouble())).toFloat()
                    canvas.save()
                    canvas.translate(px, py)
                    canvas.rotate(angle)
                    entityPaint.color = (p.color and 0x00FFFFFF) or (0x66 shl 24)
                    canvas.drawCircle(0f, 0f, 7f, entityPaint)
                    dstRect.set(-9f, -9f, 9f, 9f)
                    canvas.drawBitmap(wBmp, null, dstRect, spritePaint)
                    canvas.restore()
                } else {
                    entityPaint.color = p.color
                    canvas.drawCircle(px, py, 4.5f, entityPaint)
                }
            }

            // 6. FX bursts
            for (b in engine.bursts) {
                val alpha = ((b.life / b.maxLife).coerceIn(0f, 1f) * 200).toInt()
                strokePaint.color = (b.color and 0x00FFFFFF) or (alpha shl 24)
                strokePaint.strokeWidth = 2.5f
                canvas.drawCircle(b.x, b.y, b.radius, strokePaint)
                if (b.label.isNotEmpty()) {
                    textPaint.color = b.color
                    canvas.drawText(b.label, b.x, b.y - b.radius * 0.4f, textPaint)
                }
            }

            // 7. Pending building placement hint (real HD building ghost)
            engine.pendingBuildType?.let { bt ->
                val tx = (hoverWorldX / ts).toInt()
                val ty = (hoverWorldY / ts).toInt()
                val ok = engine.canPlaceBuilding(bt, tx, ty, engine.localTeam)
                val sz = bt.sizeTiles * ts
                val bx = tx * ts
                val by = ty * ts
                sprites.building(bt)?.let { bmp ->
                    spritePaint.alpha = 150
                    dstRect.set(bx - 4f, by - 10f, bx + sz + 4f, by + sz + 2f)
                    canvas.drawBitmap(bmp, null, dstRect, spritePaint)
                    spritePaint.alpha = 255
                }
                strokePaint.color = if (ok) 0xFF4ADE80.toInt() else 0xFFEF4444.toInt()
                strokePaint.strokeWidth = 3f
                canvas.drawRect(bx, by, bx + sz, by + sz, strokePaint)
            }
        }

        canvas.restore()

        // 8. Weather overlay (screen space)
        if (engine.weather != WeatherMode.CLEAR) {
            canvas.drawColor(if (engine.weather == WeatherMode.STORM) 0x330F172A else 0x1A1E293B)
            synchronized(engine.lock) {
                for (d in engine.rainDrops) {
                    canvas.drawLine(d.x, d.y, d.x - d.len * 0.35f, d.y + d.len, rainPaint)
                }
            }
        }
        if (engine.lightningFlash > 0f) {
            val a = (engine.lightningFlash.coerceIn(0f, 1f) * 180).toInt()
            canvas.drawColor((a shl 24) or 0x00FFFFFF)
        }

        // 9. Multi-select drag box
        if (draggingBox) {
            val l = min(boxStartX, boxEndX)
            val t = min(boxStartY, boxEndY)
            val r = max(boxStartX, boxEndX)
            val b = max(boxStartY, boxEndY)
            canvas.drawRect(l, t, r, b, boxPaint)
            canvas.drawRect(l, t, r, b, boxStroke)
        }
    }
}
