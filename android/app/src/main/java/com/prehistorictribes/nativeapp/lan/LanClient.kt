package com.prehistorictribes.nativeapp.lan

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper
import com.prehistorictribes.nativeapp.model.*
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.PrintWriter
import java.net.Socket
import java.util.concurrent.Executors

/**
 * Native WiFi LAN client with Android NSD auto-discovery.
 * Connects to any host phone/tablet on the same WiFi with zero copy-paste codes.
 */
class LanClient(private val context: Context) {
    interface Listener {
        fun onHostsChanged(hosts: List<DiscoveredHost>) {}
        fun onConnected() {}
        fun onDisconnected(reason: String) {}
        fun onRooms(rooms: List<LanRoomInfo>) {}
        fun onPlayers(selfId: String, players: List<LanPlayerInfo>) {}
        fun onRoomCreated(room: LanRoomInfo) {}
        fun onRoomJoined(room: LanRoomInfo) {}
        fun onPeerJoined(peerName: String) {}
        fun onPeerLeft(reason: String) {}
        fun onInvited(invite: IncomingInvite) {}
        fun onInviteSent(targetName: String, room: LanRoomInfo) {}
        fun onInviteDeclined(byName: String) {}
        fun onRelay(msg: JSONObject) {}
        fun onError(message: String) {}
    }

    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newCachedThreadPool()
    private var socket: Socket? = null
    private var out: PrintWriter? = null
    private var nsdManager: NsdManager? = null
    private var discListener: NsdManager.DiscoveryListener? = null
    private val discovered = linkedMapOf<String, DiscoveredHost>()
    @Volatile var isConnected = false
        private set
    @Volatile var listener: Listener? = null

    fun startDiscovery() {
        stopDiscovery()
        try {
            val mgr = context.getSystemService(Context.NSD_SERVICE) as NsdManager
            nsdManager = mgr
            val dl = object : NsdManager.DiscoveryListener {
                override fun onDiscoveryStarted(regType: String) {}
                override fun onServiceFound(service: NsdServiceInfo) {
                    if (service.serviceType != LanHostServer.SERVICE_TYPE) return
                    try {
                        @Suppress("DEPRECATION")
                        mgr.resolveService(service, object : NsdManager.ResolveListener {
                            override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
                            override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                                @Suppress("DEPRECATION")
                                val hostAddr = serviceInfo.host?.hostAddress ?: return
                                val entry = DiscoveredHost(serviceInfo.serviceName, hostAddr, serviceInfo.port)
                                synchronized(discovered) { discovered[serviceInfo.serviceName] = entry }
                                main.post { listener?.onHostsChanged(discovered.values.toList()) }
                            }
                        })
                    } catch (_: Throwable) {}
                }
                override fun onServiceLost(service: NsdServiceInfo) {
                    synchronized(discovered) { discovered.remove(service.serviceName) }
                    main.post { listener?.onHostsChanged(discovered.values.toList()) }
                }
                override fun onDiscoveryStopped(serviceType: String) {}
                override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}
                override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
            }
            discListener = dl
            mgr.discoverServices(LanHostServer.SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, dl)
        } catch (_: Throwable) {}
    }

    fun stopDiscovery() {
        try {
            discListener?.let { nsdManager?.stopServiceDiscovery(it) }
        } catch (_: Throwable) {}
        discListener = null
    }

    fun connect(host: String, port: Int, playerName: String) {
        disconnect()
        io.execute {
            try {
                val sock = Socket(host, port)
                sock.tcpNoDelay = true
                socket = sock
                val pw = PrintWriter(sock.getOutputStream(), true)
                out = pw
                isConnected = true
                main.post { listener?.onConnected() }
                send(JSONObject().put("type", "hello").put("name", playerName))

                val reader = BufferedReader(InputStreamReader(sock.getInputStream()))
                var line: String? = null
                while (isConnected && reader.readLine().also { line = it } != null) {
                    val raw = line ?: continue
                    if (raw.isBlank()) continue
                    val m = try { JSONObject(raw) } catch (_: Throwable) { continue }
                    handleMessage(m)
                }
            } catch (e: Throwable) {
                main.post { listener?.onError(e.message ?: "Could not connect to $host:$port") }
            } finally {
                val was = isConnected
                isConnected = false
                try { socket?.close() } catch (_: Throwable) {}
                socket = null
                out = null
                if (was) main.post { listener?.onDisconnected("Disconnected") }
            }
        }
    }

    private fun handleMessage(m: JSONObject) {
        when (m.optString("type")) {
            "rooms" -> {
                val arr = m.optJSONArray("rooms") ?: return
                val list = MutableList(arr.length()) { i -> parseRoom(arr.getJSONObject(i)) }
                main.post { listener?.onRooms(list) }
            }
            "players" -> {
                val selfId = m.optString("selfId")
                val arr = m.optJSONArray("players") ?: return
                val list = MutableList(arr.length()) { i ->
                    val o = arr.getJSONObject(i)
                    LanPlayerInfo(o.optString("id"), o.optString("name"), o.optString("status"))
                }
                main.post { listener?.onPlayers(selfId, list) }
            }
            "created" -> m.optJSONObject("room")?.let { r -> main.post { listener?.onRoomCreated(parseRoom(r)) } }
            "joined" -> m.optJSONObject("room")?.let { r -> main.post { listener?.onRoomJoined(parseRoom(r)) } }
            "peer-joined" -> main.post { listener?.onPeerJoined(m.optString("peerName", "Player 2")) }
            "peer-left" -> main.post { listener?.onPeerLeft(m.optString("reason", "Player left")) }
            "invited" -> main.post {
                listener?.onInvited(
                    IncomingInvite(
                        fromId = m.optString("fromId"),
                        fromName = m.optString("fromName", "Player"),
                        roomId = m.optString("roomId"),
                        roomName = m.optString("roomName", "2P Match")
                    )
                )
            }
            "invite-sent" -> m.optJSONObject("room")?.let { r ->
                main.post { listener?.onInviteSent(m.optString("targetName", "Player"), parseRoom(r)) }
            }
            "invite-declined" -> main.post { listener?.onInviteDeclined(m.optString("byName", "Player")) }
            "relay" -> m.optJSONObject("msg")?.let { payload -> main.post { listener?.onRelay(payload) } }
            "error" -> main.post { listener?.onError(m.optString("message", "Error")) }
        }
    }

    private fun parseRoom(o: JSONObject) = LanRoomInfo(
        id = o.optString("id"),
        name = o.optString("name"),
        hostName = o.optString("hostName"),
        isPrivate = o.optBoolean("isPrivate", false),
        playerCount = o.optInt("playerCount", 1),
        maxPlayers = o.optInt("maxPlayers", 2),
        status = o.optString("status", "waiting")
    )

    fun send(obj: JSONObject) {
        val pw = out ?: return
        io.execute {
            synchronized(pw) {
                try { pw.println(obj.toString()) } catch (_: Throwable) {}
            }
        }
    }

    fun sendRelay(msg: JSONObject) = send(JSONObject().put("type", "relay").put("msg", msg))

    fun disconnect() {
        isConnected = false
        try { socket?.close() } catch (_: Throwable) {}
        socket = null
        out = null
    }
}
