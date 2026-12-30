/**
 * Lightweight WebRTC P2P session for 2-player online matches.
 *
 * Uses manual invite/reply codes (base64-encoded SDP with gathered ICE candidates)
 * so it runs directly on GitHub Pages with zero backend servers required.
 * The transport interface is intentionally minimal so a WebSocket or Firebase
 * signaling relay can be swapped in later without changing game code.
 */

import type { CustomMapData } from "../editor/CustomMap";

export type PeerRole = "host" | "guest";
export type ConnectionState = "idle" | "gathering" | "waiting" | "connecting" | "connected" | "disconnected" | "error";

export type MultiplayerMessage =
  | { type: "start"; map: CustomMapData; difficulty: 1 | 2; seed: number }
  | { type: "order"; unitIds: number[]; cell: number; x: number; y: number; run: boolean }
  | { type: "build"; kind: number; x: number; y: number }
  | { type: "weather"; mode: "clear" | "rain" | "storm" }
  | { type: "chat"; text: string }
  | { type: "ping"; ts: number }
  | { type: "pong"; ts: number };

const STUN_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

function encodeCode(obj: unknown): string {
  const json = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeCode<T>(code: string): T {
  const cleaned = code.trim().replace(/-/g, "+").replace(/_/g, "/");
  const pad = cleaned.length % 4 === 0 ? "" : "=".repeat(4 - (cleaned.length % 4));
  const bin = atob(cleaned + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const json = new TextDecoder().decode(bytes);
  return JSON.parse(json) as T;
}

function waitForIceComplete(pc: RTCPeerConnection, timeoutMs = 4500): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(cleanup, timeoutMs);
    function cleanup() {
      window.clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    }
    function onChange() {
      if (pc.iceGatheringState === "complete") cleanup();
    }
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

export interface PeerSessionEvents {
  onState(state: ConnectionState, detail?: string): void;
  onMessage(msg: MultiplayerMessage): void;
}

export class PeerSession {
  role: PeerRole | null = null;
  state: ConnectionState = "idle";
  transport: "webrtc" | "lan" = "webrtc";
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private ws: WebSocket | null = null;

  constructor(private events: PeerSessionEvents) {}

  setMessageHandler(onMessage: (msg: MultiplayerMessage) => void): void {
    this.events = { ...this.events, onMessage };
  }

  private setState(next: ConnectionState, detail?: string): void {
    this.state = next;
    this.events.onState(next, detail);
  }

  private dispatchIncoming(msg: MultiplayerMessage): void {
    if (msg.type === "ping") {
      this.send({ type: "pong", ts: msg.ts });
      return;
    }
    this.events.onMessage(msg);
  }

  /** Attach an active WiFi LAN lobby WebSocket for zero-copy-paste gameplay relay. */
  attachLanSocket(ws: WebSocket, role: PeerRole, connected = false): void {
    this.close();
    this.transport = "lan";
    this.role = role;
    this.ws = ws;
    if (connected) this.setState("connected");
    else this.setState("waiting");
  }

  /** Forward a relayed game message received on the attached LAN WebSocket. */
  receiveLanMessage(msg: MultiplayerMessage): void {
    if (this.transport !== "lan") return;
    this.dispatchIncoming(msg);
  }

  /** Update LAN session connection state when a peer joins or leaves. */
  setLanState(next: ConnectionState, detail?: string): void {
    if (this.transport !== "lan") return;
    this.setState(next, detail);
  }

  private setupConnection(role: PeerRole, lanOnly = false): RTCPeerConnection {
    this.close();
    this.transport = "webrtc";
    this.role = role;
    const pc = new RTCPeerConnection({ iceServers: lanOnly ? [] : STUN_SERVERS });
    this.pc = pc;
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") this.setState("connected");
      else if (pc.connectionState === "failed" || pc.connectionState === "disconnected" || pc.connectionState === "closed") {
        this.setState("disconnected");
      }
    };
    return pc;
  }

  private attachChannel(dc: RTCDataChannel): void {
    this.channel = dc;
    dc.onopen = () => this.setState("connected");
    dc.onclose = () => this.setState("disconnected");
    dc.onerror = () => this.setState("error", "Channel error");
    dc.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as MultiplayerMessage;
        this.dispatchIncoming(msg);
      } catch {
        // Ignore malformed packets.
      }
    };
  }

  /** Host step 1: create an invite code to share with Player 2. */
  async createInvite(lanOnly = false): Promise<string> {
    const pc = this.setupConnection("host", lanOnly);
    this.setState("gathering");
    const dc = pc.createDataChannel("pt-game", { ordered: true });
    this.attachChannel(dc);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceComplete(pc);
    this.setState("waiting");
    return encodeCode(pc.localDescription);
  }

  /** Guest step 1: accept Host's invite code and return a reply code to send back. */
  async acceptInvite(inviteCode: string, lanOnly = false): Promise<string> {
    const offer = decodeCode<RTCSessionDescriptionInit>(inviteCode);
    if (!offer || offer.type !== "offer" || !offer.sdp) {
      throw new Error("Invalid invite code");
    }
    const pc = this.setupConnection("guest", lanOnly);
    this.setState("gathering");
    pc.ondatachannel = (event) => this.attachChannel(event.channel);
    await pc.setRemoteDescription(offer);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIceComplete(pc);
    this.setState("connecting");
    return encodeCode(pc.localDescription);
  }

  /** Host step 2: apply Guest's reply code to complete the P2P connection. */
  async completeHandshake(replyCode: string): Promise<void> {
    if (!this.pc || this.role !== "host") throw new Error("Create an invite code first");
    const answer = decodeCode<RTCSessionDescriptionInit>(replyCode);
    if (!answer || answer.type !== "answer" || !answer.sdp) {
      throw new Error("Invalid reply code");
    }
    this.setState("connecting");
    await this.pc.setRemoteDescription(answer);
  }

  send(msg: MultiplayerMessage): boolean {
    if (this.transport === "lan") {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
      try {
        this.ws.send(JSON.stringify({ type: "relay", msg }));
        return true;
      } catch {
        return false;
      }
    }
    if (!this.channel || this.channel.readyState !== "open") return false;
    try {
      this.channel.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: "leave" }));
        }
        this.ws.close();
      } catch { /* ignore */ }
      this.ws = null;
    }
    try { this.channel?.close(); } catch { /* ignore */ }
    try { this.pc?.close(); } catch { /* ignore */ }
    this.channel = null;
    this.pc = null;
    this.role = null;
    if (this.state !== "idle") this.setState("idle");
  }
}
