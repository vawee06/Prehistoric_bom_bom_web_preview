package com.prehistorictribes.nativeapp.ui

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.widget.*
import com.prehistorictribes.nativeapp.data.StorageManager
import com.prehistorictribes.nativeapp.lan.LanClient
import com.prehistorictribes.nativeapp.lan.LanHostServer
import com.prehistorictribes.nativeapp.model.*
import com.prehistorictribes.nativeapp.sim.GameEngine
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.*

object Dialogs {

    private fun cardBg(fill: Int = 0xFF4A3420.toInt(), stroke: Int = 0xFF2B1C0E.toInt()): GradientDrawable =
        GradientDrawable().apply {
            setColor(fill)
            cornerRadius = 18f
            setStroke(3, stroke)
        }

    private fun styledButton(ctx: Context, text: String, bg: Int, onClick: () -> Unit): Button =
        Button(ctx).apply {
            this.text = text
            setTextColor(Color.WHITE)
            textSize = 12f
            isAllCaps = false
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            background = GradientDrawable().apply {
                setColor(bg)
                cornerRadius = 12f
                setStroke(2, 0xFF2B1C0E.toInt())
            }
            setPadding(20, 10, 20, 10)
            setOnClickListener { onClick() }
        }

    private fun label(ctx: Context, text: String, size: Float = 13f, color: Int = 0xFFFFF6DF.toInt(), bold: Boolean = false): TextView =
        TextView(ctx).apply {
            this.text = text
            textSize = size
            setTextColor(color)
            if (bold) typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        }

    private fun input(ctx: Context, hint: String, value: String = "", isPassword: Boolean = false): EditText =
        EditText(ctx).apply {
            this.hint = hint
            setText(value)
            setTextColor(0xFF2C1D0F.toInt())
            setHintTextColor(0xFF7A634A.toInt())
            textSize = 13f
            if (isPassword) inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            background = GradientDrawable().apply {
                setColor(0xFFF5EBD1.toInt())
                cornerRadius = 10f
                setStroke(2, 0xFF2B1C0E.toInt())
            }
            setPadding(18, 12, 18, 12)
        }

    // ---- 1. WEAPON FORGE ----
    fun showWeaponForge(act: Activity, storage: StorageManager, onChanged: (List<CustomWeapon>) -> Unit) {
        val weapons = storage.loadWeapons()
        val root = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(28, 22, 28, 22)
            background = cardBg()
        }
        val scroll = ScrollView(act).apply { addView(root) }
        val dialog = AlertDialog.Builder(act).setView(scroll).create()

        fun refresh() {
            root.removeAllViews()
            root.addView(label(act, "Weapon Forge (Forged at Armory)", 17f, bold = true))
            val nameInp = input(act, "Weapon name (e.g. Flame Spear)", "Flame Spear")
            val baseSpin = Spinner(act).apply {
                adapter = ArrayAdapter(act, android.R.layout.simple_spinner_dropdown_item, WeaponBase.entries.map { it.label })
            }
            val effSpin = Spinner(act).apply {
                adapter = ArrayAdapter(act, android.R.layout.simple_spinner_dropdown_item, WeaponEffect.entries.map { it.label })
            }
            val statsRow = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL }
            val atkInp = input(act, "ATK", "8").apply { inputType = InputType.TYPE_CLASS_NUMBER }
            val defInp = input(act, "DEF", "2").apply { inputType = InputType.TYPE_CLASS_NUMBER }
            val hpInp = input(act, "HP", "20").apply { inputType = InputType.TYPE_CLASS_NUMBER }
            statsRow.addView(atkInp, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            statsRow.addView(defInp, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            statsRow.addView(hpInp, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

            root.addView(label(act, "Name:", 12f, 0xFFFDE68A.toInt()))
            root.addView(nameInp)
            root.addView(label(act, "Base Type / Effect:", 12f, 0xFFFDE68A.toInt()))
            val spinRow = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL }
            spinRow.addView(baseSpin, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            spinRow.addView(effSpin, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            root.addView(spinRow)
            root.addView(label(act, "Bonuses (ATK / DEF / HP):", 12f, 0xFFFDE68A.toInt()))
            root.addView(statsRow)

            val btnRow = LinearLayout(act).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(0, 12, 0, 12)
            }
            btnRow.addView(styledButton(act, "+ Create Weapon", 0xFF3E8E35.toInt()) {
                val w = CustomWeapon(
                    id = "wpn_${System.currentTimeMillis()}",
                    name = nameInp.text.toString().trim().ifEmpty { "Tribe Weapon" }.take(24),
                    base = WeaponBase.entries[baseSpin.selectedItemPosition],
                    atkBonus = atkInp.text.toString().toIntOrNull()?.coerceIn(0, 40) ?: 5,
                    defBonus = defInp.text.toString().toIntOrNull()?.coerceIn(0, 25) ?: 1,
                    spdBonus = 1,
                    hpBonus = hpInp.text.toString().toIntOrNull()?.coerceIn(0, 120) ?: 10,
                    effect = WeaponEffect.entries[effSpin.selectedItemPosition],
                    effectPower = 12
                )
                weapons.add(w)
                storage.saveWeapons(weapons)
                onChanged(weapons.toList())
                refresh()
            })
            btnRow.addView(styledButton(act, "Export JSON", 0xFF2563EB.toInt()) {
                val json = storage.exportWeaponsJson(weapons)
                val cm = act.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("weapons", json))
                Toast.makeText(act, "Copied ${weapons.size} weapon(s) to clipboard!", Toast.LENGTH_SHORT).show()
            })
            btnRow.addView(styledButton(act, "Import", 0xFF92400E.toInt()) {
                val imp = input(act, "Paste weapon JSON...")
                AlertDialog.Builder(act)
                    .setTitle("Import Weapons JSON")
                    .setView(imp)
                    .setPositiveButton("Import") { _, _ ->
                        try {
                            val imported = storage.importWeaponsJson(imp.text.toString())
                            weapons.addAll(imported)
                            storage.saveWeapons(weapons)
                            onChanged(weapons.toList())
                            refresh()
                        } catch (_: Throwable) {
                            Toast.makeText(act, "Invalid JSON", Toast.LENGTH_SHORT).show()
                        }
                    }
                    .setNegativeButton("Cancel", null)
                    .show()
            })
            root.addView(btnRow)

            root.addView(label(act, "Saved Weapons (${weapons.size}):", 13f, bold = true))
            for (w in weapons.toList()) {
                val row = LinearLayout(act).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(12, 8, 12, 8)
                    background = cardBg(0xFF332315.toInt())
                }
                row.addView(
                    label(act, "${w.name} (${w.base.label}, +${w.atkBonus} ATK, +${w.hpBonus} HP, ${w.effect.label})", 12f, w.effect.colorHex),
                    LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                )
                row.addView(styledButton(act, "Del", 0xFF991B1B.toInt()) {
                    weapons.removeAll { it.id == w.id }
                    storage.saveWeapons(weapons)
                    onChanged(weapons.toList())
                    refresh()
                })
                root.addView(row)
            }
            root.addView(styledButton(act, "Close", 0xFF6B4C2D.toInt()) { dialog.dismiss() })
        }
        refresh()
        dialog.show()
    }

    // ---- 2. MAP EDITOR ----
    fun showMapEditor(act: Activity, engine: GameEngine, storage: StorageManager, onPlay: (CustomMapData) -> Unit) {
        val root = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(28, 22, 28, 22)
            background = cardBg()
        }
        val dialog = AlertDialog.Builder(act).setView(ScrollView(act).apply { addView(root) }).create()

        root.addView(label(act, "Custom Map Generator & Editor", 17f, bold = true))
        val nameInp = input(act, "Map Name", "Family Valley")
        val sizeSpin = Spinner(act).apply {
            adapter = ArrayAdapter(act, android.R.layout.simple_spinner_dropdown_item, listOf("40 x 40 (Fast)", "56 x 56 (Normal)", "72 x 72 (Large)"))
            setSelection(1)
        }
        val themeSpin = Spinner(act).apply {
            adapter = ArrayAdapter(act, android.R.layout.simple_spinner_dropdown_item, MapTheme.entries.map { it.label })
        }
        val symCheck = CheckBox(act).apply {
            text = "Symmetrical 2-Player Arena"
            isChecked = true
            setTextColor(0xFFFFF6DF.toInt())
        }
        val densityBar = SeekBar(act).apply { max = 2; progress = 1 }

        root.addView(label(act, "Map Name:", 12f, 0xFFFDE68A.toInt()))
        root.addView(nameInp)
        root.addView(label(act, "Size:", 12f, 0xFFFDE68A.toInt()))
        root.addView(sizeSpin)
        root.addView(label(act, "Theme:", 12f, 0xFFFDE68A.toInt()))
        root.addView(themeSpin)
        root.addView(label(act, "Resource Density:", 12f, 0xFFFDE68A.toInt()))
        root.addView(densityBar)
        root.addView(symCheck)

        val row = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, 14, 0, 8) }
        row.addView(styledButton(act, "Generate & Play", 0xFF3E8E35.toInt()) {
            val sz = when (sizeSpin.selectedItemPosition) { 0 -> 40; 2 -> 72; else -> 56 }
            val m = engine.generateMap(
                name = nameInp.text.toString().trim().ifEmpty { "Custom Map" },
                width = sz,
                height = sz,
                theme = MapTheme.entries[themeSpin.selectedItemPosition],
                resourceDensity = densityBar.progress + 1,
                symmetrical = symCheck.isChecked
            )
            val saved = storage.loadMaps()
            saved.add(0, m)
            storage.saveMaps(saved.take(10))
            dialog.dismiss()
            onPlay(m)
        })
        row.addView(styledButton(act, "Cancel", 0xFF6B4C2D.toInt()) { dialog.dismiss() })
        root.addView(row)
        dialog.show()
    }

    // ---- 3. VILLAGER ROSTER ----
    fun showVillagerRoster(act: Activity, engine: GameEngine, onFocusUnit: (UnitEntity) -> Unit) {
        val root = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24, 18, 24, 18)
            background = cardBg()
        }
        val dialog = AlertDialog.Builder(act).setView(ScrollView(act).apply { addView(root) }).create()
        val villagers = synchronized(engine.lock) { engine.units.filter { it.team == engine.localTeam }.toList() }
        root.addView(label(act, "Villager Roster (${villagers.size})", 17f, bold = true))
        root.addView(label(act, "Tap a villager to jump to them, or change job immediately:", 11f, 0xFFFDE68A.toInt()))

        for (u in villagers) {
            val row = LinearLayout(act).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(12, 8, 12, 8)
                background = cardBg(0xFF332315.toInt())
            }
            val info = label(
                act,
                "${u.name} • HP ${u.hp.toInt()}/${u.maxHp.toInt()} • ATK ${u.atk.toInt()}" +
                    (if (u.weaponName != null) " • ${u.weaponName}" else ""),
                12f
            ).apply {
                setOnClickListener {
                    onFocusUnit(u)
                    dialog.dismiss()
                }
            }
            val jobSpin = Spinner(act).apply {
                adapter = ArrayAdapter(act, android.R.layout.simple_spinner_dropdown_item, VillagerJob.entries.map { it.label })
                setSelection(u.job.ordinal)
                onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
                    var init = true
                    override fun onItemSelected(parent: AdapterView<*>?, view: View?, pos: Int, id: Long) {
                        if (init) { init = false; return }
                        engine.assignJob(u.id, VillagerJob.entries[pos])
                    }
                    override fun onNothingSelected(parent: AdapterView<*>?) {}
                }
            }
            row.addView(info, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.3f))
            row.addView(jobSpin, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            root.addView(row)
        }
        root.addView(styledButton(act, "Close", 0xFF6B4C2D.toInt()) { dialog.dismiss() })
        dialog.show()
    }

    // ---- 4. SAVE SLOTS (5 independent slots) ----
    fun showSaveSlots(
        act: Activity,
        storage: StorageManager,
        engine: GameEngine,
        inGame: Boolean,
        onLoaded: () -> Unit
    ) {
        val root = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24, 18, 24, 18)
            background = cardBg()
        }
        val dialog = AlertDialog.Builder(act).setView(ScrollView(act).apply { addView(root) }).create()
        val fmt = SimpleDateFormat("MMM d HH:mm", Locale.getDefault())

        fun refresh() {
            root.removeAllViews()
            root.addView(label(act, "Save Slots (5 Slots)", 17f, bold = true))
            for (meta in storage.getSaveMetas()) {
                val row = LinearLayout(act).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(12, 10, 12, 10)
                    background = cardBg(0xFF332315.toInt())
                }
                val desc = if (meta.isEmpty) "Slot ${meta.slot}: Empty"
                else "Slot ${meta.slot}: ${meta.mapName} • ${meta.villagerCount} villagers\n${fmt.format(Date(meta.timestamp))}"
                row.addView(label(act, desc, 12f), LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

                if (inGame) {
                    row.addView(styledButton(act, "Save", 0xFF3E8E35.toInt()) {
                        storage.saveSlot(meta.slot, engine.exportSnapshot("Slot ${meta.slot}"))
                        Toast.makeText(act, "Saved to Slot ${meta.slot}", Toast.LENGTH_SHORT).show()
                        refresh()
                    })
                }
                if (!meta.isEmpty) {
                    row.addView(styledButton(act, "Load", 0xFF2563EB.toInt()) {
                        storage.loadSlot(meta.slot)?.let { snap ->
                            engine.loadSnapshot(snap)
                            dialog.dismiss()
                            onLoaded()
                        }
                    })
                    row.addView(styledButton(act, "Del", 0xFF991B1B.toInt()) {
                        storage.deleteSlot(meta.slot)
                        refresh()
                    })
                }
                root.addView(row)
            }
            root.addView(styledButton(act, "Close", 0xFF6B4C2D.toInt()) { dialog.dismiss() })
        }
        refresh()
        dialog.show()
    }

    // ---- 5. NATIVE WiFi LAN LOBBY (Zero-PC Host + NSD Auto-Discovery + Invites) ----
    fun showLanLobby(
        act: Activity,
        storage: StorageManager,
        hostServer: LanHostServer,
        lanClient: LanClient,
        onMatchStart: (map: CustomMapData, team: Int, isHost: Boolean) -> Unit,
        engine: GameEngine
    ) {
        val root = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24, 18, 24, 18)
            background = cardBg()
        }
        val dialog = AlertDialog.Builder(act).setView(ScrollView(act).apply { addView(root) }).create()

        var playerName = storage.getPlayerName()
        var status = "Tap Host on This Device or pick a discovered WiFi host below."
        var hosts = listOf<DiscoveredHost>()
        var rooms = listOf<LanRoomInfo>()
        var players = listOf<LanPlayerInfo>()
        var selfId = ""
        var activeRoom: LanRoomInfo? = null
        var incomingInvite: IncomingInvite? = null
        var isHostRole = false
        var peerReady = false

        fun render() {
            if (!dialog.isShowing) return
            root.removeAllViews()
            root.addView(label(act, "WiFi LAN Multiplayer (No PC Needed)", 16f, bold = true))
            root.addView(label(act, status, 11f, 0xFFFDE68A.toInt()))

            incomingInvite?.let { inv ->
                val banner = LinearLayout(act).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(12, 10, 12, 10)
                    background = cardBg(0xFF14532D.toInt(), 0xFF86EFAC.toInt())
                }
                banner.addView(label(act, "${inv.fromName} invited you to play!", 13f, bold = true))
                val bRow = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL }
                bRow.addView(styledButton(act, "Accept", 0xFF22C55E.toInt()) {
                    lanClient.send(JSONObject().put("type", "invite-accept").put("roomId", inv.roomId).put("name", playerName))
                })
                bRow.addView(styledButton(act, "Decline", 0xFF991B1B.toInt()) {
                    lanClient.send(JSONObject().put("type", "invite-decline").put("fromId", inv.fromId).put("name", playerName))
                    incomingInvite = null
                    render()
                })
                banner.addView(bRow)
                root.addView(banner)
            }

            if (activeRoom != null) {
                val r = activeRoom!!
                root.addView(label(act, "Room: ${r.name} (${if (r.isPrivate) "Private" else "Public"})", 14f, bold = true))
                if (isHostRole) {
                    val startBtn = styledButton(act, if (peerReady) "Start 2P Match!" else "Waiting for Player 2...", 0xFF3E8E35.toInt()) {
                        if (!peerReady) return@styledButton
                        val seed = Random().nextInt(999999)
                        val map = engine.generateMap("2P WiFi Arena", 56, 56, MapTheme.MEADOW, seed, 2, true)
                        lanClient.sendRelay(JSONObject().put("type", "start").put("map", map.toJson()))
                        dialog.dismiss()
                        onMatchStart(map, 0, true)
                    }
                    startBtn.isEnabled = peerReady
                    root.addView(startBtn)
                } else {
                    root.addView(label(act, "Waiting for host to start the match...", 12f))
                }
                root.addView(styledButton(act, "Leave Room", 0xFF991B1B.toInt()) {
                    lanClient.send(JSONObject().put("type", "leave"))
                    activeRoom = null
                    peerReady = false
                    render()
                })
                return
            }

            val nameInp = input(act, "Your Name (e.g. Dad, Mom, Kid)", playerName)
            val saveNameBtn = styledButton(act, "Set Name", 0xFF745534.toInt()) {
                playerName = nameInp.text.toString().trim().ifEmpty { "Player" }.take(24)
                storage.setPlayerName(playerName)
                if (lanClient.isConnected) {
                    lanClient.send(JSONObject().put("type", "hello").put("name", playerName))
                }
            }
            val nameRow = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL }
            nameRow.addView(nameInp, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            nameRow.addView(saveNameBtn)
            root.addView(nameRow)

            if (!lanClient.isConnected) {
                root.addView(styledButton(act, "Host on This Device (WiFi Server)", 0xFF3E8E35.toInt()) {
                    playerName = nameInp.text.toString().trim().ifEmpty { "Host" }.take(24)
                    storage.setPlayerName(playerName)
                    status = "Starting embedded WiFi LAN server..."
                    render()
                    hostServer.start(
                        serviceDisplayName = "PT-$playerName",
                        onReady = { ip, port ->
                            act.runOnUiThread {
                                status = "Hosting at $ip:$port (auto-visible on WiFi!)"
                                lanClient.connect("127.0.0.1", port, playerName)
                                render()
                            }
                        },
                        onError = { err ->
                            act.runOnUiThread { status = err; render() }
                        }
                    )
                })

                root.addView(label(act, "Auto-Discovered Hosts (${hosts.size}):", 13f, bold = true))
                for (h in hosts) {
                    root.addView(styledButton(act, "Connect: ${h.serviceName} (${h.host}:${h.port})", 0xFF2563EB.toInt()) {
                        playerName = nameInp.text.toString().trim().ifEmpty { "Player" }
                        storage.setPlayerName(playerName)
                        lanClient.connect(h.host, h.port, playerName)
                    })
                }
                val ipInp = input(act, "Manual Host IP (e.g. 192.168.1.10)", "")
                val manRow = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL }
                manRow.addView(ipInp, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
                manRow.addView(styledButton(act, "Join IP", 0xFF745534.toInt()) {
                    val raw = ipInp.text.toString().trim()
                    if (raw.isNotEmpty()) {
                        val parts = raw.split(":")
                        val p = parts.getOrNull(1)?.toIntOrNull() ?: LanHostServer.DEFAULT_PORT
                        lanClient.connect(parts[0], p, nameInp.text.toString().trim().ifEmpty { "Player" })
                    }
                })
                root.addView(manRow)
            } else {
                // Connected to LAN host: create Public/Private room OR invite available players OR join rooms
                val rNameInp = input(act, "Room Name", "$playerName's Tribe")
                val privCheck = CheckBox(act).apply { text = "Private (Password)"; setTextColor(0xFFFFF6DF.toInt()) }
                val pwInp = input(act, "Password (if Private)", "", true)
                root.addView(rNameInp)
                val pRow = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL }
                pRow.addView(privCheck)
                pRow.addView(pwInp, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
                root.addView(pRow)
                root.addView(styledButton(act, "Create & Host Room", 0xFF3E8E35.toInt()) {
                    isHostRole = true
                    lanClient.send(
                        JSONObject()
                            .put("type", "create")
                            .put("name", rNameInp.text.toString().trim().ifEmpty { "$playerName's Tribe" })
                            .put("hostName", playerName)
                            .put("isPrivate", privCheck.isChecked)
                            .put("password", pwInp.text.toString().trim())
                    )
                })

                val others = players.filter { it.id != selfId }
                root.addView(label(act, "Players on WiFi (${others.size}):", 13f, bold = true))
                for (p in others) {
                    val row = LinearLayout(act).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        setPadding(10, 6, 10, 6)
                        background = cardBg(0xFF332315.toInt())
                    }
                    row.addView(label(act, "${p.name} • ${p.status}", 12f), LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
                    val btn = styledButton(act, if (p.status == "available") "Invite" else "Busy", 0xFF2563EB.toInt()) {
                        isHostRole = true
                        lanClient.send(JSONObject().put("type", "invite").put("targetId", p.id))
                    }
                    btn.isEnabled = p.status == "available"
                    row.addView(btn)
                    root.addView(row)
                }

                root.addView(label(act, "Open Rooms (${rooms.size}):", 13f, bold = true))
                for (r in rooms) {
                    val row = LinearLayout(act).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = Gravity.CENTER_VERTICAL
                        setPadding(10, 6, 10, 6)
                        background = cardBg(0xFF332315.toInt())
                    }
                    row.addView(
                        label(act, "${if (r.isPrivate) "LOCK " else ""}${r.name} (${r.playerCount}/2)", 12f),
                        LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                    )
                    row.addView(styledButton(act, "Join", 0xFF3E8E35.toInt()) {
                        if (r.isPrivate) {
                            val pwBox = input(act, "Room password", "", true)
                            AlertDialog.Builder(act)
                                .setTitle("Enter Password for ${r.name}")
                                .setView(pwBox)
                                .setPositiveButton("Join") { _, _ ->
                                    isHostRole = false
                                    lanClient.send(
                                        JSONObject().put("type", "join").put("roomId", r.id)
                                            .put("name", playerName).put("password", pwBox.text.toString().trim())
                                    )
                                }
                                .setNegativeButton("Cancel", null)
                                .show()
                        } else {
                            isHostRole = false
                            lanClient.send(JSONObject().put("type", "join").put("roomId", r.id).put("name", playerName))
                        }
                    })
                    root.addView(row)
                }
            }

            root.addView(styledButton(act, "Close", 0xFF6B4C2D.toInt()) { dialog.dismiss() })
        }

        lanClient.listener = object : LanClient.Listener {
            override fun onHostsChanged(hostsList: List<DiscoveredHost>) { hosts = hostsList; render() }
            override fun onConnected() { status = "Connected to WiFi LAN lobby!"; render() }
            override fun onDisconnected(reason: String) { status = reason; activeRoom = null; render() }
            override fun onRooms(roomsList: List<LanRoomInfo>) { rooms = roomsList; render() }
            override fun onPlayers(id: String, list: List<LanPlayerInfo>) { selfId = id; players = list; render() }
            override fun onRoomCreated(room: LanRoomInfo) { activeRoom = room; peerReady = false; status = "Waiting for Player 2..."; render() }
            override fun onRoomJoined(room: LanRoomInfo) { activeRoom = room; incomingInvite = null; status = "Joined ${room.name}!"; render() }
            override fun onPeerJoined(peerName: String) { peerReady = true; status = "$peerName joined! Ready to start."; render() }
            override fun onPeerLeft(reason: String) { peerReady = false; status = reason; render() }
            override fun onInvited(invite: IncomingInvite) { incomingInvite = invite; render() }
            override fun onInviteSent(targetName: String, room: LanRoomInfo) { activeRoom = room; isHostRole = true; status = "Invited $targetName..."; render() }
            override fun onInviteDeclined(byName: String) { status = "$byName declined the invite."; render() }
            override fun onError(message: String) { status = "Error: $message"; render() }
            override fun onRelay(msg: JSONObject) {
                if (msg.optString("type") == "start") {
                    msg.optJSONObject("map")?.let { mo ->
                        dialog.dismiss()
                        onMatchStart(CustomMapData.fromJson(mo), 1, false)
                    }
                }
            }
        }

        dialog.setOnDismissListener { lanClient.stopDiscovery() }
        lanClient.startDiscovery()
        dialog.show()
        render()
    }
}
