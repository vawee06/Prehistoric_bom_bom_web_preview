import { ui } from "../text/UiText";
import { generateCustomMap, type CustomMapData } from "../editor/CustomMap";
import { PeerSession, type ConnectionState, type MultiplayerMessage } from "./PeerSession";

export interface MultiplayerLobbyCallbacks {
  onStartMatch(info: { session: PeerSession; map: CustomMapData; team: 0 | 1; difficulty: 1 | 2 }): void;
  onClose(): void;
}

export function openMultiplayerLobby(host: HTMLElement, callbacks: MultiplayerLobbyCallbacks): () => void {
  const overlay = document.createElement("div");
  overlay.className = "mp-lobby";
  host.append(overlay);

  const t = (key: string, fallback: string) => {
    const v = ui(key);
    return v === key ? fallback : v;
  };

  let view: "choose" | "host" | "guest" = "choose";
  let inviteCode = "";
  let replyCode = "";
  let statusText = "";
  let connected = false;
  let launched = false;
  let pendingMap: CustomMapData | null = null;

  const session = new PeerSession({
    onState(state: ConnectionState, detail?: string) {
      connected = state === "connected";
      if (state === "gathering") statusText = t("mp.gathering", "Preparing connection...");
      else if (state === "waiting") statusText = t("mp.waiting", "Share your invite code with Player 2");
      else if (state === "connecting") statusText = t("mp.connecting", "Connecting...");
      else if (state === "connected") statusText = t("mp.connected", "Connected! Ready to start.");
      else if (state === "disconnected") statusText = t("mp.disconnected", "Disconnected");
      else if (state === "error") statusText = detail || t("mp.error", "Connection error");
      else statusText = "";
      render();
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

  const makeBtn = (cls: string, label: string, onClick: () => void, disabled = false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = label;
    b.disabled = disabled;
    b.addEventListener("click", onClick);
    return b;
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

  function render(): void {
    overlay.replaceChildren();
    const card = document.createElement("div");
    card.className = "mp-card";

    const header = document.createElement("div");
    header.className = "mp-header";
    const backBtn = makeBtn("me-btn me-icon-btn", "←", () => {
      if (view === "choose") { close(true); callbacks.onClose(); }
      else { session.close(); view = "choose"; inviteCode = ""; replyCode = ""; statusText = ""; connected = false; render(); }
    });
    const title = document.createElement("h2");
    title.className = "mp-title";
    title.textContent = t("mp.title", "2-Player Online");
    header.append(backBtn, title);

    const ruleNote = document.createElement("p");
    ruleNote.className = "mp-note";
    ruleNote.textContent = t("mp.rules", "Fog of War is locked ON and Auto-AI is disabled in 2-player matches.");

    card.append(header, ruleNote);

    if (view === "choose") {
      const actions = document.createElement("div");
      actions.className = "mp-actions";
      actions.append(
        makeBtn("mp-primary-btn", t("mp.host", "Host Match (Player 1)"), async () => {
          view = "host";
          statusText = t("mp.gathering", "Preparing connection...");
          render();
          try {
            inviteCode = await session.createInvite();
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
      card.append(actions);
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

      const startBtn = makeBtn("mp-primary-btn", t("mp.start", "Start 2P Match"), () => {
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
      }, !connected);

      card.append(step1, outBox, copyBtn, step2, inBox, connectBtn, startBtn);
    } else {
      const step1 = document.createElement("label");
      step1.className = "mp-label";
      step1.textContent = t("mp.step1Guest", "1. Paste Player 1's Invite Code:");
      const inBox = makeCodeBox(t("mp.invitePlaceholder", "Paste invite code..."), "", false);
      const genBtn = makeBtn("mp-secondary-btn", t("mp.makeReply", "Generate Reply Code"), async () => {
        try {
          replyCode = await session.acceptInvite(inBox.value);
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

    if (statusText) {
      const st = document.createElement("p");
      st.className = "mp-status" + (connected ? " is-ok" : "");
      st.textContent = statusText;
      card.append(st);
    }

    overlay.append(card);
  }

  function close(destroySession: boolean): void {
    if (destroySession) session.close();
    overlay.remove();
  }

  render();
  return () => close(true);
}
