import { ui } from "../text/UiText";
import { generateCustomMap, type CustomMapData } from "../editor/CustomMap";
import { PeerSession, type ConnectionState, type MultiplayerMessage } from "./PeerSession";

export interface MultiplayerLobbyCallbacks {
  onStartMatch(info: { session: PeerSession; map: CustomMapData; team: 0 | 1; difficulty: 1 | 2 }): void;
  onClose(): void;
}

interface LanRoomSummary {
  id: string;
  name: string;
  hostName: string;
  isPrivate: boolean;
  playerCount: number;
  maxPlayers: number;
  status: "waiting" | "playing";
}

interface LanPlayerSummary {
  id: string;
  name: string;
  status: "available" | "in-room" | "playing";
}

interface IncomingInvite {
  fromId: string;
  fromName: string;
  roomId: string;
  roomName: string;
}

function getSavedName(): string {
  try {
    const v = localStorage.getItem("pt.mpName")?.trim();
    if (v) return v.slice(0, 24);
  } catch { /* ignore */ }
  return "Player";
}

function saveName(name: string): void {
  try { localStorage.setItem("pt.mpName", name.trim().slice(0, 24)); } catch { /* ignore */ }
}

function buildWsUrl(httpBase?: string): string {
  if (httpBase && httpBase.trim()) {
    const cleaned = httpBase.trim().replace(/\/+$/, "");
    const withProto = /^https?:\/\//i.test(cleaned) || /^wss?:\/\//i.test(cleaned)
      ? cleaned
      : `http://${cleaned}`;
    const u = new URL(withProto);
    const proto = u.protocol === "https:" || u.protocol === "wss:" ? "wss:" : "ws:";
    return `${proto}//${u.host}/ws`;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

function buildApiUrl(httpBase?: string): string {
  if (httpBase && httpBase.trim()) {
    const cleaned = httpBase.trim().replace(/\/+$/, "");
    const withProto = /^https?:\/\//i.test(cleaned) ? cleaned : `http://${cleaned}`;
    return `${withProto}/api/lan`;
  }
  return "/api/lan";
}

export function openMultiplayerLobby(host: HTMLElement, callbacks: MultiplayerLobbyCallbacks): () => void {
  const overlay = document.createElement("div");
  overlay.className = "mp-lobby";
  host.append(overlay);

  const t = (key: string, fallback: string) => {
    const v = ui(key);
    return v === key ? fallback : v;
  };

  // Navigation & state
  let mode: "lan" | "manual" = "lan";
  let view: "choose" | "lan-create" | "lan-waiting" | "lan-joined" | "host" | "guest" = "choose";

  // LAN state
  let lanStatus: "probing" | "connected" | "unavailable" = "probing";
  let lanWs: WebSocket | null = null;
  let lanBaseInput = "";
  let lanError = "";
  let playerName = getSavedName();
  let roomName = `${playerName}'s Tribe`;
  let roomPrivate = false;
  let roomPassword = "";
  let rooms: LanRoomSummary[] = [];
  let players: LanPlayerSummary[] = [];
  let selfId = "";
  let incomingInvite: IncomingInvite | null = null;
  let nameSyncTimer = 0;
  let activeRoom: LanRoomSummary | null = null;
  let peerName = "";
  let passwordPromptRoomId: string | null = null;
  let joinPassword = "";

  // Manual WebRTC fallback state
  let manualLanOnly = true;
  let inviteCode = "";
  let replyCode = "";

  // Shared session state
  let statusText = "";
  let connected = false;
  let launched = false;
  let pendingMap: CustomMapData | null = null;
  let disposed = false;

  const session = new PeerSession({
    onState(state: ConnectionState, detail?: string) {
      connected = state === "connected";
      if (state === "gathering") statusText = t("mp.gathering", "Preparing connection...");
      else if (state === "waiting") statusText = t("mp.waiting", "Waiting for Player 2...");
      else if (state === "connecting") statusText = t("mp.connecting", "Connecting...");
      else if (state === "connected") statusText = t("mp.connected", "Connected! Ready to start.");
      else if (state === "disconnected") statusText = t("mp.disconnected", "Disconnected");
      else if (state === "error") statusText = detail || t("mp.error", "Connection error");
      else statusText = "";
      if (!disposed) render();
    },
    onMessage(msg: MultiplayerMessage) {
      if (msg.type === "start" && !launched) {
        launched = true;
        close(false);
        callbacks.onStartMatch({
          session,
          map: msg.map,
          team: 1,
          difficulty: msg.difficulty,
        });
      }
    },
  });

  function sendLan(payload: Record<string, unknown>): boolean {
    if (!lanWs || lanWs.readyState !== WebSocket.OPEN) return false;
    try {
      lanWs.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function disconnectLanSocket(): void {
    if (!lanWs) return;
    const ws = lanWs;
    lanWs = null;
    try { ws.close(); } catch { /* ignore */ }
  }

  function connectLan(httpBase?: string): void {
    disconnectLanSocket();
    lanStatus = "probing";
    lanError = "";
    render();

    const wsUrl = buildWsUrl(httpBase);
    let opened = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      lanStatus = "unavailable";
      lanError = "Invalid LAN server address.";
      render();
      return;
    }
    lanWs = ws;

    const timeout = window.setTimeout(() => {
      if (!opened && lanWs === ws) {
        lanStatus = "unavailable";
        lanError = "Could not reach LAN server. Check the IP address and WiFi.";
        disconnectLanSocket();
        render();
      }
    }, 3000);

    ws.onopen = () => {
      window.clearTimeout(timeout);
      opened = true;
      lanStatus = "connected";
      lanError = "";
      sendLan({ type: "hello", name: playerName });
      if (!disposed) render();
    };

    ws.onmessage = (event) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      if (data.type === "relay") {
        session.receiveLanMessage(data.msg as MultiplayerMessage);
        return;
      }

      if (disposed) return;

      if (data.type === "rooms" && Array.isArray(data.rooms)) {
        rooms = data.rooms as LanRoomSummary[];
        if (document.activeElement?.getAttribute("data-mp-keepfocus") !== "1") render();
      } else if (data.type === "players" && Array.isArray(data.players)) {
        if (typeof data.selfId === "string") selfId = data.selfId;
        players = data.players as LanPlayerSummary[];
        if (document.activeElement?.getAttribute("data-mp-keepfocus") !== "1") render();
      } else if (data.type === "invited" && typeof data.roomId === "string") {
        incomingInvite = {
          fromId: typeof data.fromId === "string" ? data.fromId : "",
          fromName: typeof data.fromName === "string" ? data.fromName : "Player",
          roomId: data.roomId,
          roomName: typeof data.roomName === "string" ? data.roomName : "2P Match",
        };
        mode = "lan";
        render();
      } else if (data.type === "invite-sent" && data.room) {
        activeRoom = data.room as LanRoomSummary;
        const targetName = typeof data.targetName === "string" ? data.targetName : "Player";
        peerName = "";
        connected = false;
        session.attachLanSocket(ws, "host", false);
        view = "lan-waiting";
        statusText = `Invited ${targetName}! Waiting for them to accept...`;
        lanError = "";
        render();
      } else if (data.type === "invite-declined") {
        const byName = typeof data.byName === "string" ? data.byName : "Player";
        statusText = `${byName} declined the invite.`;
        render();
      } else if (data.type === "created" && data.room) {
        activeRoom = data.room as LanRoomSummary;
        peerName = "";
        connected = false;
        session.attachLanSocket(ws, "host", false);
        view = "lan-waiting";
        statusText = "Waiting for Player 2 to join on WiFi...";
        lanError = "";
        render();
      } else if (data.type === "joined" && data.room) {
        activeRoom = data.room as LanRoomSummary;
        incomingInvite = null;
        passwordPromptRoomId = null;
        joinPassword = "";
        connected = true;
        session.attachLanSocket(ws, "guest", true);
        view = "lan-joined";
        statusText = `Joined ${activeRoom.name}! Waiting for host to start...`;
        lanError = "";
        render();
      } else if (data.type === "peer-joined") {
        peerName = typeof data.peerName === "string" ? data.peerName : "Player 2";
        connected = true;
        session.setLanState("connected");
        statusText = `${peerName} joined! Click Start 2P Match.`;
        render();
      } else if (data.type === "peer-left") {
        const reason = typeof data.reason === "string" ? data.reason : "Player left.";
        if (view === "lan-waiting") {
          peerName = "";
          connected = false;
          session.setLanState("waiting");
          statusText = `${reason} Waiting for another player...`;
        } else if (view === "lan-joined") {
          activeRoom = null;
          connected = false;
          view = "choose";
          statusText = reason;
        }
        render();
      } else if (data.type === "error") {
        lanError = typeof data.message === "string" ? data.message : "Action failed.";
        render();
      }
    };

    ws.onerror = () => {
      window.clearTimeout(timeout);
      if (!opened && lanWs === ws) {
        lanStatus = "unavailable";
        if (!disposed) render();
      }
    };

    ws.onclose = () => {
      window.clearTimeout(timeout);
      if (lanWs === ws) {
        lanWs = null;
        if (!launched && !disposed) {
          lanStatus = "unavailable";
          if (view === "lan-waiting" || view === "lan-joined") {
            view = "choose";
            activeRoom = null;
            connected = false;
          }
          render();
        }
      }
    };
  }

  async function probeSameOriginLan(): Promise<void> {
    if (disposed) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1400);
    try {
      const res = await fetch(buildApiUrl(), { cache: "no-store", signal: controller.signal });
      if (!res.ok) throw new Error("not lan");
      const json = (await res.json()) as { lan?: boolean; rooms?: LanRoomSummary[] };
      if (json && json.lan) {
        if (Array.isArray(json.rooms)) rooms = json.rooms;
        connectLan();
        return;
      }
    } catch {
      // No LAN server on this origin (e.g. GitHub Pages)
    } finally {
      window.clearTimeout(timer);
    }
    if (!disposed) {
      lanStatus = "unavailable";
      render();
    }
  }

  const makeBtn = (cls: string, label: string, onClick: () => void, disabled = false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = label;
    b.disabled = disabled;
    b.addEventListener("click", onClick);
    return b;
  };

  const makeInput = (placeholder: string, value: string, type = "text") => {
    const inp = document.createElement("input");
    inp.type = type;
    inp.className = "mp-input";
    inp.placeholder = placeholder;
    inp.value = value;
    return inp;
  };

  const makeCodeBox = (placeholder: string, value: string, readOnly: boolean) => {
    const ta = document.createElement("textarea");
    ta.className = "mp-code";
    ta.placeholder = placeholder;
    ta.value = value;
    ta.readOnly = readOnly;
    ta.rows = 3;
    return ta;
  };

  const copyText = async (text: string, btn: HTMLButtonElement) => {
    try {
      await navigator.clipboard.writeText(text);
      const orig = btn.textContent;
      btn.textContent = t("mp.copied", "Copied!");
      setTimeout(() => { btn.textContent = orig; }, 1400);
    } catch {
      btn.textContent = t("mp.copyFail", "Select & copy");
    }
  };

  function startHostMatch(): void {
    if (!connected || launched) return;
    launched = true;
    const seed = Math.floor(Math.random() * 999999);
    const map = pendingMap ?? generateCustomMap({
      name: "2P Arena",
      width: 64,
      height: 64,
      theme: "meadow",
      seed,
      resourceDensity: 2,
      animalCount: 8,
      villagerCount: 10,
      stock: [0, 15, 25, 15, 8],
      symmetrical: true,
    });
    pendingMap = map;
    session.send({ type: "start", map, difficulty: 1, seed });
    close(false);
    callbacks.onStartMatch({ session, map, team: 0, difficulty: 1 });
  }

  function renderTabs(): HTMLElement {
    const tabs = document.createElement("div");
    tabs.className = "mp-tabs";
    const lanTab = makeBtn(
      "mp-tab" + (mode === "lan" ? " is-active" : ""),
      "📶 WiFi LAN",
      () => {
        if (mode === "lan") return;
        session.close();
        mode = "lan";
        view = "choose";
        inviteCode = "";
        replyCode = "";
        statusText = "";
        connected = false;
        if (lanStatus === "unavailable") void probeSameOriginLan();
        render();
      },
    );
    const manualTab = makeBtn(
      "mp-tab" + (mode === "manual" ? " is-active" : ""),
      "📋 Manual Code",
      () => {
        if (mode === "manual") return;
        if (view === "lan-waiting" || view === "lan-joined") {
          sendLan({ type: "leave" });
          activeRoom = null;
        }
        mode = "manual";
        view = "choose";
        statusText = "";
        lanError = "";
        connected = false;
        render();
      },
    );
    tabs.append(lanTab, manualTab);
    return tabs;
  }

  function renderLanView(card: HTMLElement): void {
    if (lanStatus === "probing") {
      const p = document.createElement("p");
      p.className = "mp-status";
      p.textContent = "Checking WiFi LAN server...";
      card.append(p);
      return;
    }

    if (lanStatus === "unavailable") {
      const info = document.createElement("div");
      info.className = "mp-lan-guide";
      info.innerHTML =
        `<strong>No WiFi LAN server detected</strong>` +
        `<p>To host &amp; join rooms without copy-paste codes on Android &amp; PC:</p>` +
        `<ol>` +
        `<li>On one PC on the same WiFi, run:<br><code>npm --prefix web run lan</code></li>` +
        `<li>Open the printed <code>http://192.168.x.x:3000</code> URL on all devices.</li>` +
        `</ol>`;

      const row = document.createElement("div");
      row.className = "mp-inline-row";
      const addrInp = makeInput("http://192.168.1.10:3000", lanBaseInput);
      addrInp.addEventListener("input", () => { lanBaseInput = addrInp.value; });
      const goBtn = makeBtn("mp-small-btn", "Connect", () => {
        if (!addrInp.value.trim()) {
          void probeSameOriginLan();
          return;
        }
        connectLan(addrInp.value.trim());
      });
      row.append(addrInp, goBtn);

      card.append(info, row);
      if (lanError) {
        const err = document.createElement("p");
        err.className = "mp-error";
        err.textContent = lanError;
        card.append(err);
      }
      return;
    }

    if (view === "lan-create") {
      const nameLbl = document.createElement("label");
      nameLbl.className = "mp-label";
      nameLbl.textContent = "Room Name:";
      const rInp = makeInput("My Tribe Room", roomName);
      rInp.maxLength = 36;
      rInp.addEventListener("input", () => { roomName = rInp.value; });

      const visLbl = document.createElement("label");
      visLbl.className = "mp-label";
      visLbl.textContent = "Room Privacy:";
      const visRow = document.createElement("div");
      visRow.className = "mp-seg";
      visRow.append(
        makeBtn("mp-seg-btn" + (!roomPrivate ? " is-active" : ""), "🌐 Public", () => {
          roomPrivate = false;
          render();
        }),
        makeBtn("mp-seg-btn" + (roomPrivate ? " is-active" : ""), "🔒 Private", () => {
          roomPrivate = true;
          render();
        }),
      );

      card.append(nameLbl, rInp, visLbl, visRow);

      if (roomPrivate) {
        const pwLbl = document.createElement("label");
        pwLbl.className = "mp-label";
        pwLbl.textContent = "Room Password:";
        const pwInp = makeInput("Enter password...", roomPassword, "password");
        pwInp.maxLength = 32;
        pwInp.addEventListener("input", () => { roomPassword = pwInp.value; });
        card.append(pwLbl, pwInp);
      }

      const createBtn = makeBtn("mp-primary-btn", "Create & Host Room", () => {
        if (roomPrivate && !roomPassword.trim()) {
          lanError = "Enter a password for a Private room, or switch to Public.";
          render();
          return;
        }
        saveName(playerName);
        lanError = "";
        sendLan({
          type: "create",
          name: roomName.trim() || `${playerName}'s Tribe`,
          hostName: playerName.trim() || "Host",
          isPrivate: roomPrivate,
          password: roomPrivate ? roomPassword.trim() : "",
        });
      });

      card.append(createBtn);
      if (lanError) {
        const err = document.createElement("p");
        err.className = "mp-error";
        err.textContent = lanError;
        card.append(err);
      }
      return;
    }

    if (view === "lan-waiting" && activeRoom) {
      const box = document.createElement("div");
      box.className = "mp-room-banner";
      const badge = activeRoom.isPrivate ? "🔒 Private" : "🌐 Public";
      box.innerHTML =
        `<div class="mp-room-banner-title">${escapeHtml(activeRoom.name)}</div>` +
        `<div class="mp-room-banner-meta">${badge} • ${connected ? "2/2" : "1/2"} Players` +
        `${peerName ? ` • Opponent: ${escapeHtml(peerName)}` : ""}</div>`;

      const startBtn = makeBtn("mp-primary-btn", t("mp.start", "Start 2P Match"), startHostMatch, !connected);
      const cancelBtn = makeBtn("mp-small-btn", "Close Room", () => {
        sendLan({ type: "leave" });
        activeRoom = null;
        peerName = "";
        connected = false;
        statusText = "";
        view = "choose";
        render();
      });

      card.append(box, startBtn, cancelBtn);
      return;
    }

    if (view === "lan-joined" && activeRoom) {
      const box = document.createElement("div");
      box.className = "mp-room-banner";
      const badge = activeRoom.isPrivate ? "🔒 Private" : "🌐 Public";
      box.innerHTML =
        `<div class="mp-room-banner-title">${escapeHtml(activeRoom.name)}</div>` +
        `<div class="mp-room-banner-meta">${badge} • Host: ${escapeHtml(activeRoom.hostName)} • 2/2</div>`;

      const leaveBtn = makeBtn("mp-small-btn", "Leave Room", () => {
        sendLan({ type: "leave" });
        activeRoom = null;
        connected = false;
        statusText = "";
        view = "choose";
        render();
      });
      card.append(box, leaveBtn);
      return;
    }

    if (incomingInvite) {
      const inv = incomingInvite;
      const banner = document.createElement("div");
      banner.className = "mp-invite-banner";
      const txt = document.createElement("div");
      txt.className = "mp-invite-text";
      txt.innerHTML = `<strong>${escapeHtml(inv.fromName)}</strong> invited you to play!<br><span>${escapeHtml(inv.roomName)}</span>`;
      const btns = document.createElement("div");
      btns.className = "mp-invite-actions";
      btns.append(
        makeBtn("mp-primary-btn", "Accept", () => {
          saveName(playerName);
          sendLan({
            type: "invite-accept",
            roomId: inv.roomId,
            fromId: inv.fromId,
            name: playerName.trim() || "Player 2",
          });
        }),
        makeBtn("mp-small-btn", "Decline", () => {
          incomingInvite = null;
          sendLan({
            type: "invite-decline",
            fromId: inv.fromId,
            name: playerName.trim() || "Player",
          });
          render();
        }),
      );
      banner.append(txt, btns);
      card.append(banner);
    }

    // Default LAN lobby view: Your name + Host button + available players + live room list
    const nameRow = document.createElement("div");
    nameRow.className = "mp-inline-row";
    const nameLbl = document.createElement("span");
    nameLbl.className = "mp-label";
    nameLbl.textContent = "Name:";
    const nameInp = makeInput("Your name (e.g. Dad, Mom)", playerName);
    nameInp.maxLength = 24;
    nameInp.setAttribute("data-mp-keepfocus", "1");
    nameInp.addEventListener("input", () => {
      playerName = nameInp.value;
      saveName(playerName);
      window.clearTimeout(nameSyncTimer);
      nameSyncTimer = window.setTimeout(() => {
        sendLan({ type: "hello", name: playerName.trim() || "Player" });
      }, 300);
    });
    nameInp.addEventListener("blur", () => {
      window.clearTimeout(nameSyncTimer);
      sendLan({ type: "hello", name: playerName.trim() || "Player" });
    });
    nameRow.append(nameLbl, nameInp);

    const hostBtn = makeBtn("mp-primary-btn", "Host Room on WiFi", () => {
      lanError = "";
      roomName = `${(playerName || "Player").trim()}'s Tribe`;
      view = "lan-create";
      render();
    });

    const otherPlayers = players.filter((p) => p.id !== selfId);
    const playersHeader = document.createElement("div");
    playersHeader.className = "mp-list-header";
    const playersTitle = document.createElement("span");
    playersTitle.className = "mp-label";
    playersTitle.textContent = `Players on WiFi (${otherPlayers.length})`;
    const pRefreshBtn = makeBtn("mp-tiny-btn", "↻", () => {
      sendLan({ type: "list" });
    });
    playersHeader.append(playersTitle, pRefreshBtn);

    const playersWrap = document.createElement("div");
    playersWrap.className = "mp-room-list";
    if (otherPlayers.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mp-room-empty";
      empty.textContent = "Open this WiFi link on phones or tablets to see family & friends here!";
      playersWrap.append(empty);
    } else {
      for (const p of otherPlayers) {
        const row = document.createElement("div");
        row.className = "mp-room-item";
        const top = document.createElement("div");
        top.className = "mp-room-top";
        const meta = document.createElement("div");
        meta.className = "mp-room-meta";
        const nm = document.createElement("div");
        nm.className = "mp-room-name";
        nm.textContent = p.name;
        const badgeText = p.status === "available" ? "Available" : p.status === "in-room" ? "In Lobby" : "In Game";
        const sub = document.createElement("div");
        sub.className = "mp-room-sub";
        sub.innerHTML = `<span class="mp-player-badge is-${p.status}">${badgeText}</span>`;
        meta.append(nm, sub);
        const canInvite = p.status === "available";
        const invBtn = makeBtn("mp-small-btn", canInvite ? "Invite" : "Busy", () => {
          saveName(playerName);
          lanError = "";
          sendLan({
            type: "invite",
            targetId: p.id,
            hostName: playerName.trim() || "Player",
            roomName: `${(playerName || "Player").trim()}'s Match`,
          });
        }, !canInvite);
        top.append(meta, invBtn);
        row.append(top);
        playersWrap.append(row);
      }
    }

    card.append(nameRow, hostBtn, playersHeader, playersWrap);

    const listHeader = document.createElement("div");
    listHeader.className = "mp-list-header";
    const listTitle = document.createElement("span");
    listTitle.className = "mp-label";
    listTitle.textContent = `Rooms on this WiFi (${rooms.length})`;
    const refreshBtn = makeBtn("mp-tiny-btn", "↻", () => {
      sendLan({ type: "list" });
    });
    listHeader.append(listTitle, refreshBtn);

    const listWrap = document.createElement("div");
    listWrap.className = "mp-room-list";

    if (rooms.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mp-room-empty";
      empty.textContent = "No rooms yet. Click Host Room on WiFi to start one!";
      listWrap.append(empty);
    } else {
      for (const room of rooms) {
        const item = document.createElement("div");
        item.className = "mp-room-item";

        const top = document.createElement("div");
        top.className = "mp-room-top";
        const meta = document.createElement("div");
        meta.className = "mp-room-meta";
        const rTitle = document.createElement("div");
        rTitle.className = "mp-room-name";
        rTitle.textContent = `${room.isPrivate ? "🔒 " : ""}${room.name}`;
        const rSub = document.createElement("div");
        rSub.className = "mp-room-sub";
        rSub.textContent = `Host: ${room.hostName} • ${room.playerCount}/${room.maxPlayers} • ${room.status === "playing" ? "In game" : room.isPrivate ? "Private" : "Public"}`;
        meta.append(rTitle, rSub);

        const isFull = room.playerCount >= room.maxPlayers || room.status === "playing";
        const joinBtn = makeBtn("mp-small-btn", isFull ? "Full" : "Join", () => {
          lanError = "";
          if (room.isPrivate) {
            passwordPromptRoomId = passwordPromptRoomId === room.id ? null : room.id;
            joinPassword = "";
            render();
          } else {
            saveName(playerName);
            sendLan({ type: "join", roomId: room.id, name: playerName.trim() || "Player 2" });
          }
        }, isFull);
        top.append(meta, joinBtn);
        item.append(top);

        if (passwordPromptRoomId === room.id) {
          const pwRow = document.createElement("div");
          pwRow.className = "mp-inline-row";
          const pwInp = makeInput("Room password...", joinPassword, "password");
          pwInp.addEventListener("input", () => { joinPassword = pwInp.value; });
          const enterBtn = makeBtn("mp-small-btn", "Enter", () => {
            saveName(playerName);
            sendLan({
              type: "join",
              roomId: room.id,
              name: playerName.trim() || "Player 2",
              password: joinPassword.trim(),
            });
          });
          pwRow.append(pwInp, enterBtn);
          item.append(pwRow);
        }

        listWrap.append(item);
      }
    }

    card.append(listHeader, listWrap);
    if (lanError) {
      const err = document.createElement("p");
      err.className = "mp-error";
      err.textContent = lanError;
      card.append(err);
    }
  }

  function renderManualView(card: HTMLElement): void {
    if (view === "choose") {
      const lanToggle = document.createElement("label");
      lanToggle.className = "mp-check";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = manualLanOnly;
      cb.addEventListener("change", () => { manualLanOnly = cb.checked; });
      const cbText = document.createElement("span");
      cbText.textContent = "Local WiFi only (no internet / STUN)";
      lanToggle.append(cb, cbText);

      const actions = document.createElement("div");
      actions.className = "mp-actions";
      actions.append(
        makeBtn("mp-primary-btn", t("mp.host", "Host Match (Player 1)"), async () => {
          view = "host";
          statusText = t("mp.gathering", "Preparing connection...");
          render();
          try {
            inviteCode = await session.createInvite(manualLanOnly);
            render();
          } catch (e) {
            statusText = e instanceof Error ? e.message : t("mp.error", "Failed to create invite");
            render();
          }
        }),
        makeBtn("mp-secondary-btn", t("mp.join", "Join Match (Player 2)"), () => {
          view = "guest";
          statusText = t("mp.pasteInvite", "Paste Player 1's invite code below.");
          render();
        }),
      );
      card.append(lanToggle, actions);
    } else if (view === "host") {
      const step1 = document.createElement("label");
      step1.className = "mp-label";
      step1.textContent = t("mp.step1Host", "1. Send this Invite Code to Player 2:");
      const outBox = makeCodeBox(t("mp.generating", "Generating..."), inviteCode, true);
      const copyBtn = makeBtn("mp-small-btn", t("mp.copy", "Copy Invite Code"), () => {
        if (inviteCode) void copyText(inviteCode, copyBtn);
      }, !inviteCode);

      const step2 = document.createElement("label");
      step2.className = "mp-label";
      step2.textContent = t("mp.step2Host", "2. Paste Player 2's Reply Code here:");
      const inBox = makeCodeBox(t("mp.replyPlaceholder", "Paste reply code..."), "", false);
      const connectBtn = makeBtn("mp-secondary-btn", t("mp.connect", "Connect"), async () => {
        try {
          await session.completeHandshake(inBox.value);
        } catch (e) {
          statusText = e instanceof Error ? e.message : t("mp.invalidCode", "Invalid reply code");
          render();
        }
      });

      const startBtn = makeBtn("mp-primary-btn", t("mp.start", "Start 2P Match"), startHostMatch, !connected);
      card.append(step1, outBox, copyBtn, step2, inBox, connectBtn, startBtn);
    } else {
      const step1 = document.createElement("label");
      step1.className = "mp-label";
      step1.textContent = t("mp.step1Guest", "1. Paste Player 1's Invite Code:");
      const inBox = makeCodeBox(t("mp.invitePlaceholder", "Paste invite code..."), "", false);
      const genBtn = makeBtn("mp-secondary-btn", t("mp.makeReply", "Generate Reply Code"), async () => {
        try {
          replyCode = await session.acceptInvite(inBox.value, manualLanOnly);
          statusText = t("mp.sendReply", "Send this Reply Code back to Player 1 and wait...");
          render();
        } catch (e) {
          statusText = e instanceof Error ? e.message : t("mp.invalidCode", "Invalid invite code");
          render();
        }
      });

      card.append(step1, inBox, genBtn);

      if (replyCode) {
        const step2 = document.createElement("label");
        step2.className = "mp-label";
        step2.textContent = t("mp.step2Guest", "2. Send this Reply Code to Player 1:");
        const outBox = makeCodeBox("", replyCode, true);
        const copyBtn = makeBtn("mp-primary-btn", t("mp.copyReply", "Copy Reply Code"), () => {
          void copyText(replyCode, copyBtn);
        });
        card.append(step2, outBox, copyBtn);
      }
    }
  }

  function render(): void {
    overlay.replaceChildren();
    const card = document.createElement("div");
    card.className = "mp-card";

    const header = document.createElement("div");
    header.className = "mp-header";
    const backBtn = makeBtn("me-btn me-icon-btn", "←", () => {
      if (view === "choose") {
        close(true);
        callbacks.onClose();
      } else if (view === "lan-create") {
        view = "choose";
        lanError = "";
        render();
      } else if (view === "lan-waiting" || view === "lan-joined") {
        sendLan({ type: "leave" });
        activeRoom = null;
        peerName = "";
        connected = false;
        statusText = "";
        view = "choose";
        render();
      } else {
        session.close();
        view = "choose";
        inviteCode = "";
        replyCode = "";
        statusText = "";
        connected = false;
        render();
      }
    });
    const title = document.createElement("h2");
    title.className = "mp-title";
    title.textContent = t("mp.title", "2-Player Multiplayer");
    header.append(backBtn, title);

    const ruleNote = document.createElement("p");
    ruleNote.className = "mp-note";
    ruleNote.textContent = t("mp.rules", "Fog of War is locked ON and Auto-AI is disabled in 2-player matches.");

    card.append(header, renderTabs(), ruleNote);

    if (mode === "lan") renderLanView(card);
    else renderManualView(card);

    if (statusText) {
      const st = document.createElement("p");
      st.className = "mp-status" + (connected ? " is-ok" : "");
      st.textContent = statusText;
      card.append(st);
    }

    overlay.append(card);
  }

  function close(destroySession: boolean): void {
    disposed = true;
    if (destroySession) {
      session.close();
      disconnectLanSocket();
    }
    overlay.remove();
  }

  render();
  void probeSameOriginLan();
  return () => close(true);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => (
    ch === "&" ? "&amp;"
      : ch === "<" ? "&lt;"
        : ch === ">" ? "&gt;"
          : ch === "\"" ? "&quot;"
            : "&#39;"
  ));
}
