package com.prehistorictribes.nativeapp.lan

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.PrintWriter
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Embedded zero-PC WiFi LAN server running directly on the host Android phone or tablet.
 * Broadcasts itself via Android NSD (mDNS) so family phones & tablets auto-discover it
 * on the same WiFi/hotspot with zero IP typing and zero copy-paste codes.
 */
class LanHostServer(private val context: Context) {
    companion object {
        const val SERVICE_TYPE = "_ptribes._tcp."
        const val DEFAULT_PORT = 45454
    }

    private data class ClientConn(
        val id: String,
        val socket: Socket,
        val out: PrintWriter,
        @Volatile var name: String = "Player",
        @Volatile var roomId: String? = null
    )

    private data class Room(
        val id: String,
        val name: String,
        val hostName: String,
        val isPrivate: Boolean,
        val salt: String,
        val passwordHash: String,
        val hostClientId: String,
        @Volatile var guestClientId: String? = null,
        @Volatile var status: String = "waiting"
    )

    private val pool = Executors.newCachedThreadPool()
    private val clients = ConcurrentHashMap<String, ClientConn>()
    private val rooms = ConcurrentHashMap<String, Room>()
    private val rng = SecureRandom()
    private var serverSocket: ServerSocket? = null
    private var nsdManager: NsdManager? = null
    private var regListener: NsdManager.RegistrationListener? = null
    @Volatile var running = false
    var port: Int = DEFAULT_PORT
        private set

    fun start(serviceDisplayName: String = "PrehistoricTribes", onReady: (ip: String, port: Int) -> Unit, onError: (String) -> Unit) {
        if (running) {
            onReady(getLocalIpAddress(), port)
            return
        }
        pool.execute {
            try {
                val ss = try {
                    ServerSocket(DEFAULT_PORT)
                } catch (_: Throwable) {
                    ServerSocket(0)
                }
                serverSocket = ss
                port = ss.localPort
                running = true
                registerNsd(serviceDisplayName, port)
                onReady(getLocalIpAddress(), port)

                while (running) {
                    val sock = try {
                        ss.accept()
                    } catch (_: Throwable) {
                        break
                    }
                    sock.tcpNoDelay = true
                    handleClient(sock)
                }
            } catch (e: Throwable) {
                running = false
                onError(e.message ?: "Failed to start LAN server")
            }
        }
    }

    private fun handleClient(socket: Socket) {
        pool.execute {
            val id = randomHex(6)
            var conn: ClientConn? = null
            try {
                val out = PrintWriter(socket.getOutputStream(), true)
                val reader = BufferedReader(InputStreamReader(socket.getInputStream()))
                conn = ClientConn(id, socket, out)
                clients[id] = conn
                sendJson(conn, JSONObject().put("type", "rooms").put("rooms", buildRoomsJson()))
                broadcastPlayers()

                var line: String? = null
                while (running && reader.readLine().also { line = it } != null) {
                    val raw = line ?: continue
                    if (raw.isBlank()) continue
                    val msg = try {
                        JSONObject(raw)
                    } catch (_: Throwable) {
                        continue
                    }
                    dispatch(conn, msg)
                }
            } catch (_: Throwable) {
            } finally {
                if (conn != null) {
                    clients.remove(conn.id)
                    leaveRoom(conn, true)
                    broadcastPlayers()
                }
                try { socket.close() } catch (_: Throwable) {}
            }
        }
    }

    private fun dispatch(c: ClientConn, m: JSONObject) {
        when (m.optString("type")) {
            "ping" -> sendJson(c, JSONObject().put("type", "pong").put("ts", m.optLong("ts")))
            "hello" -> {
                c.name = m.optString("name", c.name).trim().ifEmpty { "Player" }.take(24)
                sendJson(c, JSONObject().put("type", "rooms").put("rooms", buildRoomsJson()))
                broadcastPlayers()
            }
            "list" -> {
                sendJson(c, JSONObject().put("type", "rooms").put("rooms", buildRoomsJson()))
                sendJson(c, JSONObject().put("type", "players").put("selfId", c.id).put("players", buildPlayersJson()))
            }
            "create" -> {
                leaveRoom(c, true)
                val hName = m.optString("hostName", c.name).trim().ifEmpty { c.name }.take(24)
                c.name = hName
                val rName = m.optString("name", "$hName's Tribe").trim().ifEmpty { "$hName's Tribe" }.take(32)
                val rawPw = m.optString("password", "").trim()
                val isPriv = m.optBoolean("isPrivate", false) && rawPw.isNotEmpty()
                val salt = if (isPriv) randomHex(8) else ""
                val hash = if (isPriv) sha256("$salt:$rawPw") else ""
                val r = Room(randomHex(4), rName, hName, isPriv, salt, hash, c.id)
                rooms[r.id] = r
                c.roomId = r.id
                sendJson(c, JSONObject().put("type", "created").put("room", r.toSummary()))
                broadcastRooms()
            }
            "join" -> {
                val r = rooms[m.optString("roomId")]
                if (r == null) {
                    sendErr(c, "Room not found or closed.")
                    return
                }
                if (r.guestClientId != null) {
                    sendErr(c, "Room is already full (2/2).")
                    return
                }
                if (r.isPrivate) {
                    val pw = m.optString("password", "").trim()
                    if (pw.isEmpty() || sha256("${r.salt}:$pw") != r.passwordHash) {
                        sendErr(c, "Wrong password.")
                        return
                    }
                }
                leaveRoom(c, true)
                c.name = m.optString("name", c.name).trim().ifEmpty { "Player 2" }.take(24)
                r.guestClientId = c.id
                c.roomId = r.id
                sendJson(c, JSONObject().put("type", "joined").put("room", r.toSummary()))
                clients[r.hostClientId]?.let { host ->
                    sendJson(host, JSONObject().put("type", "peer-joined").put("peerName", c.name))
                }
                broadcastRooms()
            }
            "invite" -> {
                val target = clients[m.optString("targetId")]
                if (target == null || target.id == c.id) {
                    sendErr(c, "That player is offline.")
                    return
                }
                var r = c.roomId?.let { rooms[it] }
                if (r == null || r.hostClientId != c.id) {
                    leaveRoom(c, true)
                    r = Room(randomHex(4), "${c.name}'s Match", c.name, true, "", "", c.id)
                    rooms[r.id] = r
                    c.roomId = r.id
                }
                sendJson(c, JSONObject().put("type", "invite-sent").put("targetName", target.name).put("room", r.toSummary()))
                sendJson(target, JSONObject()
                    .put("type", "invited")
                    .put("fromId", c.id)
                    .put("fromName", c.name)
                    .put("roomId", r.id)
                    .put("roomName", r.name))
                broadcastRooms()
            }
            "invite-accept" -> {
                val r = rooms[m.optString("roomId")]
                if (r == null) {
                    sendErr(c, "Invite expired.")
                    return
                }
                if (r.guestClientId != null && r.guestClientId != c.id) {
                    sendErr(c, "Someone else already joined.")
                    return
                }
                leaveRoom(c, true)
                c.name = m.optString("name", c.name).trim().ifEmpty { "Player 2" }.take(24)
                r.guestClientId = c.id
                c.roomId = r.id
                sendJson(c, JSONObject().put("type", "joined").put("room", r.toSummary()))
                clients[r.hostClientId]?.let { host ->
                    sendJson(host, JSONObject().put("type", "peer-joined").put("peerName", c.name))
                }
                broadcastRooms()
            }
            "invite-decline" -> {
                clients[m.optString("fromId")]?.let { host ->
                    sendJson(host, JSONObject().put("type", "invite-declined").put("byName", c.name))
                }
            }
            "leave" -> {
                leaveRoom(c, true)
                sendJson(c, JSONObject().put("type", "left"))
            }
            "relay" -> {
                val r = c.roomId?.let { rooms[it] } ?: return
                val targetId = if (r.hostClientId == c.id) r.guestClientId else r.hostClientId
                val target = targetId?.let { clients[it] } ?: return
                val payload = m.optJSONObject("msg") ?: return
                sendJson(target, JSONObject().put("type", "relay").put("msg", payload))
                if (payload.optString("type") == "start" && r.status != "playing") {
                    r.status = "playing"
                    broadcastRooms()
                }
            }
        }
    }

    private fun leaveRoom(c: ClientConn, notify: Boolean) {
        val rid = c.roomId ?: return
        c.roomId = null
        val r = rooms[rid] ?: return
        if (r.hostClientId == c.id) {
            if (notify) {
                r.guestClientId?.let { gid ->
                    clients[gid]?.let { g ->
                        g.roomId = null
                        sendJson(g, JSONObject().put("type", "peer-left").put("reason", "Host closed the room"))
                    }
                }
            }
            rooms.remove(rid)
            broadcastRooms()
        } else if (r.guestClientId == c.id) {
            r.guestClientId = null
            r.status = "waiting"
            if (notify) {
                clients[r.hostClientId]?.let { h ->
                    sendJson(h, JSONObject().put("type", "peer-left").put("reason", "Opponent left"))
                }
            }
            broadcastRooms()
        }
    }

    private fun Room.toSummary(): JSONObject = JSONObject().apply {
        put("id", id); put("name", name); put("hostName", hostName)
        put("isPrivate", isPrivate); put("playerCount", if (guestClientId != null) 2 else 1)
        put("maxPlayers", 2); put("status", status)
    }

    private fun buildRoomsJson(): JSONArray = JSONArray().apply {
        for (r in rooms.values) put(r.toSummary())
    }

    private fun buildPlayersJson(): JSONArray = JSONArray().apply {
        for (c in clients.values) {
            val st = c.roomId?.let { rooms[it] }?.let { if (it.status == "playing") "playing" else "in-room" } ?: "available"
            put(JSONObject().put("id", c.id).put("name", c.name).put("status", st))
        }
    }

    private fun broadcastRooms() {
        val payload = JSONObject().put("type", "rooms").put("rooms", buildRoomsJson())
        for (c in clients.values) sendJson(c, payload)
        broadcastPlayers()
    }

    private fun broadcastPlayers() {
        val list = buildPlayersJson()
        for (c in clients.values) {
            sendJson(c, JSONObject().put("type", "players").put("selfId", c.id).put("players", list))
        }
    }

    private fun sendErr(c: ClientConn, msg: String) =
        sendJson(c, JSONObject().put("type", "error").put("message", msg))

    private fun sendJson(c: ClientConn, obj: JSONObject) {
        synchronized(c.out) {
            try { c.out.println(obj.toString()) } catch (_: Throwable) {}
        }
    }

    private fun registerNsd(name: String, port: Int) {
        try {
            val mgr = context.getSystemService(Context.NSD_SERVICE) as NsdManager
            nsdManager = mgr
            val info = NsdServiceInfo().apply {
                serviceName = name
                serviceType = SERVICE_TYPE
                setPort(port)
            }
            val listener = object : NsdManager.RegistrationListener {
                override fun onServiceRegistered(serviceInfo: NsdServiceInfo) {}
                override fun onRegistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
                override fun onServiceUnregistered(serviceInfo: NsdServiceInfo) {}
                override fun onUnregistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
            }
            regListener = listener
            mgr.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (_: Throwable) {
        }
    }

    fun stop() {
        running = false
        try {
            regListener?.let { nsdManager?.unregisterService(it) }
        } catch (_: Throwable) {}
        regListener = null
        try { serverSocket?.close() } catch (_: Throwable) {}
        serverSocket = null
        for (c in clients.values) {
            try { c.socket.close() } catch (_: Throwable) {}
        }
        clients.clear()
        rooms.clear()
    }

    private fun randomHex(bytes: Int): String {
        val b = ByteArray(bytes)
        rng.nextBytes(b)
        return b.joinToString("") { "%02x".format(it) }
    }

    private fun sha256(input: String): String =
        MessageDigest.getInstance("SHA-256").digest(input.toByteArray()).joinToString("") { "%02x".format(it) }

    fun getLocalIpAddress(): String {
        return try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val nif = interfaces.nextElement()
                if (!nif.isUp || nif.isLoopback) continue
                val addrs = nif.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        return addr.hostAddress ?: "127.0.0.1"
                    }
                }
            }
            "127.0.0.1"
        } catch (_: Throwable) {
            "127.0.0.1"
        }
    }
}
