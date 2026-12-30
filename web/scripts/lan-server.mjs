#!/usr/bin/env node
/**
 * Zero-dependency WiFi LAN server for Prehistoric Tribes (Web).
 *
 * Serves the built game (web/dist) and provides a WebSocket room lobby & relay
 * so Android and PC players on the same WiFi/hotspot can host Public or Private
 * (password-protected) rooms and join directly without copy-pasting invite codes.
 *
 * Usage:
 *   npm --prefix web run build
 *   npm --prefix web run lan
 *   # optional custom port:
 *   PORT=4000 npm --prefix web run lan
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, "..", "dist");
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function parsePort() {
  const idx = process.argv.indexOf("--port");
  if (idx !== -1 && process.argv[idx + 1]) {
    const n = Number(process.argv[idx + 1]);
    if (Number.isFinite(n) && n > 0 && n < 65536) return n;
  }
  const envPort = Number(process.env.PORT);
  if (Number.isFinite(envPort) && envPort > 0 && envPort < 65536) return envPort;
  return 3000;
}

const PORT = parsePort();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".mid": "audio/midi",
  ".midi": "audio/midi",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function getLanUrls(port) {
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        urls.push({ name, url: `http://${iface.address}:${port}` });
      }
    }
  }
  return urls;
}

function hashPassword(password, salt) {
  return crypto.createHash("sha256").update(`${salt}:${password}`).digest("hex");
}

function safeEqualHex(a, b) {
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

// ---- Minimal RFC 6455 WebSocket helpers ----
function encodeWsFrame(payload, opcode = 0x1) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8");
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function decodeWsFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(cursor);
      if (bigLen > BigInt(16 * 1024 * 1024)) {
        return { frames, remaining: Buffer.alloc(0), error: "Frame too large" };
      }
      payloadLen = Number(bigLen);
      cursor += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) break;

    let payload;
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      cursor += 4;
      payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i += 1) {
        payload[i] = buffer[cursor + i] ^ mask[i & 3];
      }
    } else {
      payload = buffer.subarray(cursor, cursor + payloadLen);
    }

    cursor += payloadLen;
    frames.push({ fin, opcode, payload });
    offset = cursor;
  }

  return { frames, remaining: buffer.subarray(offset), error: null };
}

// ---- LAN Room Registry ----
/** @type {Map<string, { id: string, socket: import("node:net").Socket, name: string, roomId: string | null, alive: boolean }>} */
const clients = new Map();
/** @type {Map<string, { id: string, name: string, hostName: string, isPrivate: boolean, passwordSalt: string, passwordHash: string, hostClientId: string, guestClientId: string | null, status: "waiting" | "playing", createdAt: number }>} */
const rooms = new Map();

function sanitizeText(val, fallback, maxLen = 32) {
  const s = typeof val === "string" ? val.trim().replace(/\s+/g, " ") : "";
  return (s || fallback).slice(0, maxLen);
}

function getRoomList() {
  const list = [];
  for (const room of rooms.values()) {
    list.push({
      id: room.id,
      name: room.name,
      hostName: room.hostName,
      isPrivate: room.isPrivate,
      playerCount: room.guestClientId ? 2 : 1,
      maxPlayers: 2,
      status: room.status,
    });
  }
  return list;
}

function getPlayerList() {
  const list = [];
  for (const client of clients.values()) {
    let status = "available";
    if (client.roomId) {
      const room = rooms.get(client.roomId);
      status = room && room.status === "playing" ? "playing" : "in-room";
    }
    list.push({
      id: client.id,
      name: client.name || "Player",
      status,
    });
  }
  return list;
}

function sendJson(client, obj) {
  if (!client || client.socket.destroyed) return false;
  try {
    client.socket.write(encodeWsFrame(JSON.stringify(obj), 0x1));
    return true;
  } catch {
    return false;
  }
}

function broadcastRooms() {
  const payload = { type: "rooms", rooms: getRoomList() };
  for (const client of clients.values()) {
    sendJson(client, payload);
  }
  broadcastPlayers();
}

function broadcastPlayers() {
  const list = getPlayerList();
  for (const client of clients.values()) {
    sendJson(client, { type: "players", selfId: client.id, players: list });
  }
}

function leaveRoom(client, notifyPeer = true) {
  if (!client.roomId) return;
  const room = rooms.get(client.roomId);
  const oldRoomId = client.roomId;
  client.roomId = null;
  if (!room) return;

  if (room.hostClientId === client.id) {
    if (notifyPeer && room.guestClientId) {
      const guest = clients.get(room.guestClientId);
      if (guest) {
        guest.roomId = null;
        sendJson(guest, { type: "peer-left", reason: "Host closed the room" });
      }
    }
    rooms.delete(oldRoomId);
    broadcastRooms();
  } else if (room.guestClientId === client.id) {
    room.guestClientId = null;
    room.status = "waiting";
    if (notifyPeer) {
      const host = clients.get(room.hostClientId);
      if (host) sendJson(host, { type: "peer-left", reason: "Player 2 left" });
    }
    broadcastRooms();
  }
}

function handleClientMessage(client, data) {
  if (!data || typeof data.type !== "string") return;

  switch (data.type) {
    case "ping": {
      sendJson(client, { type: "pong", ts: data.ts ?? Date.now() });
      break;
    }

    case "hello": {
      client.name = sanitizeText(data.name, client.name || "Player", 24);
      sendJson(client, { type: "rooms", rooms: getRoomList() });
      broadcastPlayers();
      break;
    }

    case "list": {
      sendJson(client, { type: "rooms", rooms: getRoomList() });
      sendJson(client, { type: "players", selfId: client.id, players: getPlayerList() });
      break;
    }

    case "create": {
      leaveRoom(client, true);
      const hostName = sanitizeText(data.hostName ?? data.name, client.name || "Host", 24);
      client.name = hostName;
      const roomName = sanitizeText(data.name, `${hostName}'s Room`, 36);
      const rawPassword = typeof data.password === "string" ? data.password.trim() : "";
      const isPrivate = Boolean(data.isPrivate && rawPassword.length > 0);
      const passwordSalt = isPrivate ? crypto.randomBytes(8).toString("hex") : "";
      const passwordHash = isPrivate ? hashPassword(rawPassword, passwordSalt) : "";
      const id = crypto.randomBytes(4).toString("hex");

      const room = {
        id,
        name: roomName,
        hostName,
        isPrivate,
        passwordSalt,
        passwordHash,
        hostClientId: client.id,
        guestClientId: null,
        status: "waiting",
        createdAt: Date.now(),
      };
      rooms.set(id, room);
      client.roomId = id;

      sendJson(client, {
        type: "created",
        room: {
          id: room.id,
          name: room.name,
          hostName: room.hostName,
          isPrivate: room.isPrivate,
          playerCount: 1,
          maxPlayers: 2,
          status: room.status,
        },
      });
      broadcastRooms();
      break;
    }

    case "join": {
      const roomId = typeof data.roomId === "string" ? data.roomId : "";
      const room = rooms.get(roomId);
      if (!room) {
        sendJson(client, { type: "error", code: "not_found", message: "Room not found or closed." });
        return;
      }
      if (room.hostClientId === client.id) {
        sendJson(client, { type: "error", code: "own_room", message: "You are already hosting this room." });
        return;
      }
      if (room.guestClientId) {
        sendJson(client, { type: "error", code: "full", message: "This room is already full (2/2)." });
        return;
      }
      if (room.isPrivate) {
        const candidate = typeof data.password === "string" ? data.password.trim() : "";
        if (!candidate) {
          sendJson(client, { type: "error", code: "password_required", message: "Password required." });
          return;
        }
        const candidateHash = hashPassword(candidate, room.passwordSalt);
        if (!safeEqualHex(candidateHash, room.passwordHash)) {
          sendJson(client, { type: "error", code: "wrong_password", message: "Wrong password." });
          return;
        }
      }

      leaveRoom(client, true);
      client.name = sanitizeText(data.name, client.name || "Player 2", 24);
      room.guestClientId = client.id;
      client.roomId = room.id;

      const summary = {
        id: room.id,
        name: room.name,
        hostName: room.hostName,
        isPrivate: room.isPrivate,
        playerCount: 2,
        maxPlayers: 2,
        status: room.status,
      };
      sendJson(client, { type: "joined", room: summary });
      const host = clients.get(room.hostClientId);
      if (host) {
        sendJson(host, { type: "peer-joined", peerName: client.name });
      }
      broadcastRooms();
      break;
    }

    case "invite": {
      const targetId = typeof data.targetId === "string" ? data.targetId : "";
      const target = clients.get(targetId);
      if (!target || target.id === client.id) {
        sendJson(client, { type: "error", code: "player_offline", message: "That player is no longer online." });
        return;
      }
      if (data.hostName || data.name) {
        client.name = sanitizeText(data.hostName ?? data.name, client.name || "Player", 24);
      }
      // Ensure host has an open waiting room for this invite
      let room = client.roomId ? rooms.get(client.roomId) : null;
      if (!room || room.hostClientId !== client.id) {
        leaveRoom(client, true);
        const roomId = crypto.randomBytes(4).toString("hex");
        room = {
          id: roomId,
          name: sanitizeText(data.roomName, `${client.name}'s Match`, 36),
          hostName: client.name,
          isPrivate: true,
          passwordSalt: "",
          passwordHash: "",
          hostClientId: client.id,
          guestClientId: null,
          status: "waiting",
          createdAt: Date.now(),
        };
        rooms.set(roomId, room);
        client.roomId = roomId;
      } else if (room.guestClientId) {
        sendJson(client, { type: "error", code: "full", message: "Your room already has 2 players." });
        return;
      }
      const roomSummary = {
        id: room.id,
        name: room.name,
        hostName: room.hostName,
        isPrivate: room.isPrivate,
        playerCount: room.guestClientId ? 2 : 1,
        maxPlayers: 2,
        status: room.status,
      };
      sendJson(client, { type: "invite-sent", targetId: target.id, targetName: target.name, room: roomSummary });
      sendJson(target, {
        type: "invited",
        fromId: client.id,
        fromName: client.name,
        roomId: room.id,
        roomName: room.name,
      });
      broadcastRooms();
      break;
    }

    case "invite-accept": {
      const roomId = typeof data.roomId === "string" ? data.roomId : "";
      const room = rooms.get(roomId);
      if (!room) {
        sendJson(client, { type: "error", code: "not_found", message: "That invite has expired or room closed." });
        return;
      }
      if (room.guestClientId && room.guestClientId !== client.id) {
        sendJson(client, { type: "error", code: "full", message: "Someone else already joined that match." });
        return;
      }
      leaveRoom(client, true);
      client.name = sanitizeText(data.name, client.name || "Player 2", 24);
      room.guestClientId = client.id;
      client.roomId = room.id;
      const summary = {
        id: room.id,
        name: room.name,
        hostName: room.hostName,
        isPrivate: room.isPrivate,
        playerCount: 2,
        maxPlayers: 2,
        status: room.status,
      };
      sendJson(client, { type: "joined", room: summary });
      const host = clients.get(room.hostClientId);
      if (host) {
        sendJson(host, { type: "peer-joined", peerName: client.name });
      }
      broadcastRooms();
      break;
    }

    case "invite-decline": {
      const fromId = typeof data.fromId === "string" ? data.fromId : "";
      const host = clients.get(fromId);
      const declinerName = sanitizeText(data.name, client.name || "Player", 24);
      if (host) {
        sendJson(host, { type: "invite-declined", byName: declinerName });
      }
      break;
    }

    case "leave": {
      leaveRoom(client, true);
      sendJson(client, { type: "left" });
      break;
    }

    case "relay": {
      if (!client.roomId) return;
      const room = rooms.get(client.roomId);
      if (!room) return;
      const targetId = room.hostClientId === client.id ? room.guestClientId : room.hostClientId;
      if (!targetId) return;
      const target = clients.get(targetId);
      if (target) {
        sendJson(target, { type: "relay", msg: data.msg });
      }
      if (data.msg && data.msg.type === "start" && room.status !== "playing") {
        room.status = "playing";
        broadcastRooms();
      }
      break;
    }
  }
}

// ---- HTTP server ----
const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (reqUrl.pathname === "/api/lan") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify({ lan: true, version: 1, rooms: getRoomList() }));
    return;
  }

  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(503, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>Build Required</title>` +
      `<body style="font-family:system-ui;background:#231b14;color:#fff6df;padding:24px">` +
      `<h2>Prehistoric Tribes LAN Server</h2>` +
      `<p>No build found in <code>web/dist</code>. Run <code>npm --prefix web run build</code> first, then refresh.</p>` +
      `</body>`,
    );
    return;
  }

  let relPath = decodeURIComponent(reqUrl.pathname);
  if (relPath === "/") relPath = "/index.html";
  const safePath = path.normalize(path.join(DIST_DIR, relPath));
  if (!safePath.startsWith(DIST_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  let filePath = safePath;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // Only SPA-fallback for extensionless routes so missing assets 404 properly
    if (path.extname(relPath)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    filePath = path.join(DIST_DIR, "index.html");
  }

  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": mime,
    "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=3600",
  });
  fs.createReadStream(filePath).pipe(res);
});

server.on("upgrade", (req, socket) => {
  const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  if (reqUrl.pathname !== "/ws") {
    socket.destroy();
    return;
  }

  const key = req.headers["sec-websocket-key"];
  if (!key || typeof key !== "string") {
    socket.destroy();
    return;
  }

  const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n"),
  );
  socket.setNoDelay(true);

  const clientId = crypto.randomBytes(6).toString("hex");
  const client = { id: clientId, socket, name: "Player", roomId: null, alive: true };
  clients.set(clientId, client);

  let buffer = Buffer.alloc(0);
  let fragChunks = [];
  let fragOpcode = 0;

  sendJson(client, { type: "rooms", rooms: getRoomList() });
  broadcastPlayers();

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    const decoded = decodeWsFrames(buffer);
    buffer = decoded.remaining;
    if (decoded.error) {
      socket.destroy();
      return;
    }

    for (const frame of decoded.frames) {
      if (frame.opcode === 0x8) {
        // Close
        socket.end(encodeWsFrame(Buffer.alloc(0), 0x8));
        return;
      }
      if (frame.opcode === 0x9) {
        // Ping -> Pong
        socket.write(encodeWsFrame(frame.payload, 0xa));
        continue;
      }
      if (frame.opcode === 0xa) {
        client.alive = true;
        continue;
      }

      if (frame.opcode === 0x1 || frame.opcode === 0x2) {
        if (frame.fin) {
          if (frame.opcode === 0x1) {
            try {
              const parsed = JSON.parse(frame.payload.toString("utf8"));
              handleClientMessage(client, parsed);
            } catch {
              // ignore malformed JSON
            }
          }
        } else {
          fragOpcode = frame.opcode;
          fragChunks = [frame.payload];
        }
      } else if (frame.opcode === 0x0 && fragChunks.length > 0) {
        fragChunks.push(frame.payload);
        if (frame.fin) {
          const full = Buffer.concat(fragChunks);
          const op = fragOpcode;
          fragChunks = [];
          fragOpcode = 0;
          if (op === 0x1) {
            try {
              const parsed = JSON.parse(full.toString("utf8"));
              handleClientMessage(client, parsed);
            } catch {
              // ignore malformed JSON
            }
          }
        }
      }
    }
  });

  const cleanup = () => {
    if (!clients.has(clientId)) return;
    clients.delete(clientId);
    leaveRoom(client, true);
    broadcastPlayers();
  };

  socket.on("close", cleanup);
  socket.on("error", cleanup);
});

server.listen(PORT, "0.0.0.0", () => {
  const lanUrls = getLanUrls(PORT);
  console.log("");
  console.log("  Prehistoric Tribes — WiFi LAN Multiplayer Server");
  console.log("  -------------------------------------------------");
  console.log(`  Local (this PC):  http://localhost:${PORT}`);
  if (lanUrls.length > 0) {
    for (const entry of lanUrls) {
      console.log(`  WiFi (${entry.name}):  ${entry.url}`);
    }
  } else {
    console.log(`  WiFi:             Connect to a WiFi/hotspot and open http://<your-ip>:${PORT}`);
  }
  console.log("");
  console.log("  Open the WiFi URL above on Android & PC devices on the same WiFi.");
  console.log("  Host creates a Public or Private (password) room — no copy-paste codes!");
  console.log("");
});
