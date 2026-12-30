package com.prehistorictribes.nativeapp

import android.app.Activity
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.*
import com.prehistorictribes.nativeapp.audio.SoundEngine
import com.prehistorictribes.nativeapp.data.StorageManager
import com.prehistorictribes.nativeapp.lan.LanClient
import com.prehistorictribes.nativeapp.lan.LanHostServer
import com.prehistorictribes.nativeapp.model.*
import com.prehistorictribes.nativeapp.render.GameRenderer
import com.prehistorictribes.nativeapp.sim.GameEngine
import com.prehistorictribes.nativeapp.ui.Dialogs
import org.json.JSONObject

class MainActivity : Activity() {
    private lateinit var sound: SoundEngine
    private lateinit var storage: StorageManager
    private lateinit var engine: GameEngine
    private lateinit var renderer: GameRenderer
    private lateinit var hostServer: LanHostServer
    private lateinit var lanClient: LanClient

    private lateinit var rootFrame: FrameLayout
    private lateinit var startMenu: View
    private lateinit var hudOverlay: FrameLayout
    private lateinit var resourceText: TextView
    private lateinit var aiBtn: Button
    private lateinit var armsBtn: Button
    private lateinit var fxBtn: Button
    private lateinit var victoryText: TextView
    private lateinit var villagerCard: LinearLayout
    private lateinit var villagerCardText: TextView

    private val uiHandler = Handler(Looper.getMainLooper())
    private var hudTickRunnable: Runnable? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideSystemUi()

        sound = SoundEngine()
        storage = StorageManager(this)
        engine = GameEngine(sound).apply {
            customWeapons = storage.loadWeapons()
        }
        hostServer = LanHostServer(this)
        lanClient = LanClient(this)

        rootFrame = FrameLayout(this)
        renderer = GameRenderer(this, engine) {
            uiHandler.post { updateVillagerCard() }
        }
        rootFrame.addView(renderer, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))

        hudOverlay = buildHudOverlay()
        hudOverlay.visibility = View.GONE
        rootFrame.addView(hudOverlay, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))

        startMenu = buildStartMenu()
        rootFrame.addView(startMenu, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))

        setContentView(rootFrame)
        startHudUpdater()
    }

    private fun hideSystemUi() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            )
    }

    private fun buildStartMenu(): View {
        val bg = FrameLayout(this)
        try {
            assets.open("bg-menu.jpg").use { stream ->
                bg.background = BitmapDrawable(resources, BitmapFactory.decodeStream(stream))
            }
        } catch (_: Throwable) {
            bg.setBackgroundColor(0xFF2B1C0E.toInt())
        }
        // Subtle dark scrim for button readability
        bg.addView(View(this).apply { setBackgroundColor(0x66140E08) })

        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(48, 24, 48, 24)
        }
        val title = TextView(this).apply {
            text = "PREHISTORIC TRIBES"
            textSize = 32f
            setTextColor(0xFFFFF6DF.toInt())
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            setShadowLayer(8f, 0f, 3f, Color.BLACK)
        }
        val sub = TextView(this).apply {
            text = "Native Android Edition • Hardware Accelerated"
            textSize = 13f
            setTextColor(0xFFFDE68A.toInt())
            setPadding(0, 4, 0, 20)
        }
        col.addView(title)
        col.addView(sub)

        val row1 = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER }
        row1.addView(menuBtn("Play Solo", 0xFF3E8E35.toInt()) {
            val map = engine.generateMap("Prehistoric Valley", 56, 56, MapTheme.MEADOW, symmetrical = true)
            launchMatch(map, 0, false)
        })
        row1.addView(menuBtn("2P WiFi LAN", 0xFF2563EB.toInt()) {
            Dialogs.showLanLobby(
                this, storage, hostServer, lanClient,
                onMatchStart = { map, team, _ ->
                    lanClient.listener = object : LanClient.Listener {
                        override fun onRelay(msg: JSONObject) { engine.applyRemoteCommand(msg) }
                        override fun onDisconnected(reason: String) {
                            Toast.makeText(this@MainActivity, reason, Toast.LENGTH_SHORT).show()
                        }
                    }
                    engine.setRemoteSender { msg -> lanClient.sendRelay(msg) }
                    launchMatch(map, team, true)
                },
                engine = engine
            )
        })
        col.addView(row1)

        val row2 = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER; setPadding(0, 12, 0, 0) }
        row2.addView(menuBtn("Map Editor", 0xFF92400E.toInt()) {
            Dialogs.showMapEditor(this, engine, storage) { map -> launchMatch(map, 0, false) }
        })
        row2.addView(menuBtn("Weapon Forge", 0xFFB45309.toInt()) {
            Dialogs.showWeaponForge(this, storage) { list -> engine.customWeapons = list }
        })
        row2.addView(menuBtn("Saves", 0xFF6B4C2D.toInt()) {
            Dialogs.showSaveSlots(this, storage, engine, inGame = false) {
                startMenu.visibility = View.GONE
                hudOverlay.visibility = View.VISIBLE
                renderer.focusOnLocalBase()
            }
        })
        col.addView(row2)

        bg.addView(col, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
        return bg
    }

    private fun launchMatch(map: CustomMapData, team: Int, isMultiplayer: Boolean) {
        engine.customWeapons = storage.loadWeapons()
        engine.startNewMatch(map, localTeam = team, isMultiplayer = isMultiplayer)
        startMenu.visibility = View.GONE
        hudOverlay.visibility = View.VISIBLE
        renderer.focusOnLocalBase()
        updateHudText()
    }

    private fun buildHudOverlay(): FrameLayout {
        val frame = FrameLayout(this)

        // Single aligned top bar (resource hood + action buttons)
        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(12, 8, 12, 8)
            background = GradientDrawable().apply {
                setColor(0xDD2B1C0E.toInt())
                cornerRadius = 14f
                setStroke(2, 0xFF9C7B56.toInt())
            }
        }
        resourceText = TextView(this).apply {
            text = "F 45  W 65  S 40  Pop 8  Clear"
            textSize = 13f
            setTextColor(0xFFFFF6DF.toInt())
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            setPadding(10, 4, 14, 4)
        }
        topRow.addView(resourceText)

        aiBtn = hudBtn("AI: OFF", 0xFF52525B.toInt()) {
            if (engine.multiplayer) {
                Toast.makeText(this, "Auto-AI is disabled in 2P matches", Toast.LENGTH_SHORT).show()
                return@hudBtn
            }
            engine.aiTeam0 = !engine.aiTeam0
            aiBtn.text = if (engine.aiTeam0) "AI: ON" else "AI: OFF"
        }
        armsBtn = hudBtn("Arms", 0xFFB91C1C.toInt()) {
            if (engine.callToArms) {
                engine.recallFromArms()
                armsBtn.text = "Arms"
            } else {
                engine.pendingCallToArms = true
                armsBtn.text = "Tap Map"
            }
        }
        fxBtn = hudBtn("FX ON", 0xFF0E7490.toInt()) {
            engine.customWeaponsEnabled = !engine.customWeaponsEnabled
            fxBtn.text = if (engine.customWeaponsEnabled) "FX ON" else "FX OFF"
        }
        topRow.addView(aiBtn)
        topRow.addView(armsBtn)
        topRow.addView(fxBtn)
        topRow.addView(hudBtn("Units", 0xFF6B4C2D.toInt()) {
            Dialogs.showVillagerRoster(this, engine) { u ->
                synchronized(engine.lock) {
                    for (x in engine.units) x.selected = false
                    u.selected = true
                }
                renderer.focusOn(u.x, u.y)
                updateVillagerCard()
            }
        })
        topRow.addView(hudBtn("Saves", 0xFF6B4C2D.toInt()) {
            Dialogs.showSaveSlots(this, storage, engine, inGame = true) {
                renderer.focusOnLocalBase()
            }
        })
        topRow.addView(hudBtn("Menu", 0xFF44403C.toInt()) {
            hudOverlay.visibility = View.GONE
            startMenu.visibility = View.VISIBLE
        })
        frame.addView(
            topRow,
            FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
                topMargin = 8
            }
        )

        // Victory banner (never auto-closes!)
        victoryText = TextView(this).apply {
            textSize = 15f
            setTextColor(0xFFFDE047.toInt())
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            setPadding(18, 8, 18, 8)
            background = GradientDrawable().apply {
                setColor(0xEE1C1917.toInt())
                cornerRadius = 12f
                setStroke(2, 0xFFFDE047.toInt())
            }
            visibility = View.GONE
        }
        frame.addView(
            victoryText,
            FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
                topMargin = 62
            }
        )

        // Minimal bottom-left build dock
        val dock = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(6, 6, 6, 6)
            background = GradientDrawable().apply {
                setColor(0xCC2B1C0E.toInt())
                cornerRadius = 12f
                setStroke(2, 0xFF9C7B56.toInt())
            }
        }
        val buildTypes = listOf(BuildingType.HUT, BuildingType.KITCHEN, BuildingType.GYM, BuildingType.ARMORY, BuildingType.RANGE, BuildingType.TOWER)
        for (bt in buildTypes) {
            dock.addView(hudBtn(bt.shortLabel, 0xFF745534.toInt()) {
                engine.pendingBuildType = if (engine.pendingBuildType == bt) null else bt
                Toast.makeText(this, "Tap or double-tap map to build ${bt.label} (${bt.woodCost}W ${bt.stoneCost}S)", Toast.LENGTH_SHORT).show()
            })
        }
        frame.addView(
            dock,
            FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.START).apply {
                leftMargin = 10; bottomMargin = 10
            }
        )

        // Draggable compact bottom-right villager card
        villagerCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(14, 10, 14, 10)
            background = GradientDrawable().apply {
                setColor(0xDD2B1C0E.toInt())
                cornerRadius = 12f
                setStroke(2, 0xFF86EFAC.toInt())
            }
            visibility = View.GONE
        }
        villagerCardText = TextView(this).apply {
            textSize = 11f
            setTextColor(0xFFFFF6DF.toInt())
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        }
        villagerCard.addView(villagerCardText)
        makeDraggable(villagerCard)
        frame.addView(
            villagerCard,
            FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.END).apply {
                rightMargin = 10; bottomMargin = 10
            }
        )

        return frame
    }

    private fun makeDraggable(view: View) {
        var dX = 0f
        var dY = 0f
        view.setOnTouchListener { v, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> { dX = v.x - event.rawX; dY = v.y - event.rawY; true }
                MotionEvent.ACTION_MOVE -> { v.x = event.rawX + dX; v.y = event.rawY + dY; true }
                else -> false
            }
        }
    }

    private fun updateHudText() {
        val sp = engine.stock[engine.localTeam]
        val pop = synchronized(engine.lock) { engine.units.count { it.team == engine.localTeam } }
        resourceText.text = "F ${sp.food}   W ${sp.wood}   S ${sp.stone}   Pop $pop   ${engine.weather.label}"
        val banner = engine.victoryBanner
        if (banner != null) {
            victoryText.text = banner
            victoryText.visibility = View.VISIBLE
        } else {
            victoryText.visibility = View.GONE
        }
        if (engine.callToArms) armsBtn.text = "Recall"
        else if (!engine.pendingCallToArms) armsBtn.text = "Arms"
    }

    private fun updateVillagerCard() {
        val sel = synchronized(engine.lock) { engine.units.filter { it.team == engine.localTeam && it.selected } }
        if (sel.isEmpty()) {
            villagerCard.visibility = View.GONE
            return
        }
        villagerCard.visibility = View.VISIBLE
        if (sel.size == 1) {
            val u = sel[0]
            val wInfo = if (u.weaponName != null) "\n${u.weaponName} [${u.weaponEffect.label}]" else ""
            villagerCardText.text = "${u.name} (${u.job.label})\nHP ${u.hp.toInt()}/${u.maxHp.toInt()} • ATK ${u.atk.toInt()} DEF ${u.def.toInt()}$wInfo"
        } else {
            villagerCardText.text = "${sel.size} units selected\nTap ground to move"
        }
    }

    private fun startHudUpdater() {
        val r = object : Runnable {
            override fun run() {
                if (hudOverlay.visibility == View.VISIBLE) {
                    updateHudText()
                    updateVillagerCard()
                }
                uiHandler.postDelayed(this, 350)
            }
        }
        hudTickRunnable = r
        uiHandler.postDelayed(r, 350)
    }

    private fun menuBtn(text: String, bgColor: Int, onClick: () -> Unit): Button = Button(this).apply {
        this.text = text
        textSize = 14f
        isAllCaps = false
        setTextColor(Color.WHITE)
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        background = GradientDrawable().apply {
            setColor(bgColor)
            cornerRadius = 14f
            setStroke(3, 0xFF2B1C0E.toInt())
        }
        setPadding(36, 18, 36, 18)
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            setMargins(8, 0, 8, 0)
        }
        setOnClickListener { sound.playTap(); onClick() }
    }

    private fun hudBtn(text: String, bgColor: Int, onClick: () -> Unit): Button = Button(this).apply {
        this.text = text
        textSize = 11f
        isAllCaps = false
        setTextColor(Color.WHITE)
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        minimumWidth = 0
        minWidth = 0
        minimumHeight = 0
        minHeight = 0
        background = GradientDrawable().apply {
            setColor(bgColor)
            cornerRadius = 9f
            setStroke(2, 0xFF2B1C0E.toInt())
        }
        setPadding(16, 8, 16, 8)
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            setMargins(4, 0, 4, 0)
        }
        setOnClickListener { sound.playTap(); onClick() }
    }

    override fun onDestroy() {
        hudTickRunnable?.let { uiHandler.removeCallbacks(it) }
        lanClient.stopDiscovery()
        lanClient.disconnect()
        hostServer.stop()
        sound.shutdown()
        super.onDestroy()
    }
}
