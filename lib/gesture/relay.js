// Copied from SharpAxeMethod shared/relay.js. Keep the two copies the same.
// Relay: sends gesture events between the pages of one room.
//
// Every input source (the phone page now; a watch or a webcam later) sends the
// same event format through this module:
//
//   { gesture: "circle", confidence: 0.91, time: 1733580000000, source: "phone", label?: "Circle" }
//
// Only gesture events go through the relay. Raw sensor data never does.
//
// connectRelay() picks the Supabase Realtime Broadcast relay when CONFIG has a
// Supabase URL and key. Otherwise it uses a local relay (BroadcastChannel) that
// works only between tabs of one browser. The local relay is for development.
//
// Robustness (see also shared/delivery.js):
// - The phone keeps each event until the display confirms it, and sends it again
//   if needed. The display runs each event once.
// - When the connection fails or closes, the relay connects again by itself,
//   with a longer wait after each failed try (1 s, 2 s, 4 s, ... at most 15 s).
// - It connects again at once when the network comes back or the page becomes
//   visible, and it checks the connection every few seconds.

import { CONFIG } from "./config.js";
import { getSupabase, supabaseConfigured, onHeartbeat } from "./supabase.js";
import { createDelivery, isEventId } from "./delivery.js";

/** The built-in gestures. On the phone you can rename them, delete them, and add your own. */
export const DEFAULT_GESTURES = [
  { id: "circle", label: "Circle" },
  { id: "flick_right", label: "Flick right" },
  { id: "flick_left", label: "Flick left" },
  { id: "twist", label: "Twist" },
];
export const GESTURE_NAMES = DEFAULT_GESTURES.map((g) => g.id);
const NAME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
const ROOM_PATTERN = /^[A-Za-z0-9]{8,32}$/;

/** Make a random room code with no characters that look the same (0/O, 1/l/I). */
export function makeRoomCode(length = CONFIG.roomCodeLength) {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  // 256 is not a multiple of the alphabet length; reject high bytes to keep it uniform.
  let out = "";
  let i = 0;
  while (out.length < length) {
    if (i >= bytes.length) {
      crypto.getRandomValues(bytes);
      i = 0;
    }
    const b = bytes[i++];
    if (b < 256 - (256 % alphabet.length)) out += alphabet[b % alphabet.length];
  }
  return out;
}

export function isValidRoom(room) {
  return typeof room === "string" && ROOM_PATTERN.test(room);
}

/** Check and clean an event that came from the relay. Returns null if it is not valid. */
export function cleanEvent(e) {
  if (!e || typeof e !== "object") return null;
  if (typeof e.gesture !== "string" || !NAME_PATTERN.test(e.gesture)) return null;
  const confidence = Number(e.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
  const time = Number(e.time);
  return {
    gesture: e.gesture,
    confidence,
    time: Number.isFinite(time) ? time : Date.now(),
    source: typeof e.source === "string" && NAME_PATTERN.test(e.source) ? e.source : "unknown",
    // Optional readable name, for custom gestures (plain text, at most 40 characters).
    label: typeof e.label === "string" ? e.label.replace(/[\u0000-\u001f]/g, "").slice(0, 40) : undefined,
    id: isEventId(e.id) ? e.id : undefined,
  };
}

export function relayKind() {
  return supabaseConfigured() ? "supabase" : "local";
}

const RESERVED_EVENTS = new Set(["gesture", "ack", "info", "result", "app"]);
const text = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n) : "");

/**
 * Check and clean an "info" message: a receiver (the display page, the Zotero extension)
 * tells the phone its name and what each gesture does there.
 * { name, commands: [{ gesture, label, action }] }
 */
export function cleanInfo(i) {
  if (!i || typeof i !== "object") return null;
  const commands = (Array.isArray(i.commands) ? i.commands : [])
    .filter((c) => c && typeof c.gesture === "string" && NAME_PATTERN.test(c.gesture))
    .slice(0, 40)
    .map((c) => ({ gesture: c.gesture, label: text(c.label, 40) || c.gesture, action: text(c.action, 100) }));
  // Commands of one part (gesture -> command id): "zotero" for the extension, "phone" for the phone.
  const commandMap = (m) => {
    const out = {};
    if (m && typeof m === "object") for (const [g, c] of Object.entries(m).slice(0, 40)) if (NAME_PATTERN.test(g) && /^[a-z_]{1,24}$/.test(c)) out[g] = c;
    return out;
  };
  const out = { name: text(i.name, 60) || "Receiver", commands, zotero: commandMap(i.zotero), phone: commandMap(i.phone) };
  // The one gesture list as data (gesture -> action), so the phone can edit it. Only if it is small.
  if (i.actions && typeof i.actions === "object" && !Array.isArray(i.actions)) {
    const json = JSON.stringify(i.actions);
    if (json.length <= 20000) out.actions = Object.fromEntries(Object.entries(JSON.parse(json)).filter(([g]) => NAME_PATTERN.test(g)).slice(0, 40));
  }
  return out;
}

/**
 * Check an "app" message: { type, ... } between the parts of Sharp Axe
 * (for example the bookshelf: "shelf_get", "shelf", "shelf_action", and "map_set").
 */
export function cleanApp(m) {
  if (!m || typeof m !== "object" || Array.isArray(m) || typeof m.type !== "string" || !/^[a-z][a-z0-9_]{0,31}$/.test(m.type)) return null;
  try {
    return JSON.stringify(m).length <= 200000 ? m : null;
  } catch {
    return null;
  }
}

/** Check and clean a "result" message: what a receiver did with one gesture event. */
export function cleanResult(r) {
  if (!r || typeof r !== "object" || !isEventId(r.id)) return null;
  return { id: r.id, ok: r.ok !== false, text: text(r.text, 200), name: text(r.name, 60) };
}
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];
const WATCHDOG_MS = 5000;
const HIDDEN_RECONNECT_MS = 10000; // after the page was hidden this long, make a fresh connection

/**
 * Connect to a room. The relay keeps trying to connect until close() is called.
 * @param {object} p
 * @param {string} p.room
 * @param {string} p.role         "phone" or "display" (or a future source name)
 * @param {(e: object) => void} [p.onGesture]
 * @param {(status: string, detail?: object) => void} [p.onStatus]
 *   connecting | connected | reconnecting {attempt, waitMs, message} | offline | closed
 * @param {(roles: string[], peers: {role: string, name: string}[]) => void} [p.onPeers]  the OTHER pages in the room
 * @param {string} [p.name]       a readable name for this page, shown to the others (for example "Zotero extension")
 * @param {(info: object) => void} [p.onInfo]      a receiver's name and gesture list (see cleanInfo)
 * @param {(result: object) => void} [p.onResult]  what a receiver did with a gesture (see cleanResult)
 * @param {(message: object) => void} [p.onApp]    an "app" message from another part (see cleanApp)
 * @param {object} [p.delivery]   options for shared/delivery.js
 * @returns {Promise<{ kind: string, readonly status: string, send(e: object): Promise<{delivered: boolean, reason?: string, tries: number, ms: number}>,
 *   broadcast(event: string, payload: any): Promise<boolean>, sendInfo(info): Promise<boolean>,
 *   sendResult(result): Promise<boolean>, reconnect(): void, close(): void }>}
 *   send() sends a gesture event and resolves when the display confirms it (or when it is dropped).
 *   broadcast() sends any other message to the room (for clients outside these pages).
 */
export async function connectRelay(p) {
  if (!isValidRoom(p.room)) throw new Error("Room code is not valid");
  let status = "connecting";
  const onStatus = (s, d) => {
    const was = status;
    status = s;
    p.onStatus?.(s, d);
    if (s === "connected" && was !== "connected") delivery.flush();
  };
  const me = p.role + "-" + makeRoomCode(6);
  const transport = (relayKind() === "supabase" ? supabaseTransport : localTransport)({
    room: p.room,
    role: p.role,
    name: text(p.name, 60),
    me,
    onMessage: (event, payload) => {
      if (event === "info") {
        const i = cleanInfo(payload);
        if (i) p.onInfo?.(i);
      } else if (event === "result") {
        const r = cleanResult(payload);
        if (r) p.onResult?.(r);
      } else if (event === "app") {
        const m = cleanApp(payload);
        if (m) p.onApp?.(m);
      } else delivery.receive(event, payload);
    },
    onStatus,
    onPeers: p.onPeers || (() => {}),
  });
  const delivery = createDelivery({
    transmit: (event, payload) => transport.transmit(event, payload),
    isUp: () => status === "connected",
    deliver: (payload) => {
      const c = cleanEvent(payload);
      if (c) p.onGesture?.(c);
    },
    options: p.delivery,
  });
  transport.start();

  return {
    kind: transport.kind,
    get status() {
      return status;
    },
    get waiting() {
      return delivery.waiting;
    },
    send: (e) => delivery.send(e),
    async broadcast(event, payload) {
      if (RESERVED_EVENTS.has(event) || !/^[a-z][a-z0-9_-]{0,31}$/i.test(event)) return false;
      return transport.transmit(event, payload);
    },
    sendInfo: (info) => (status === "connected" ? transport.transmit("info", cleanInfo(info)) : Promise.resolve(false)),
    sendApp: (m) => {
      const c = cleanApp(m);
      return c && status === "connected" ? transport.transmit("app", c) : Promise.resolve(false);
    },
    sendResult: (r) => {
      const c = cleanResult(r);
      return c && status === "connected" ? transport.transmit("result", c) : Promise.resolve(false);
    },
    reconnect: () => transport.reconnect(),
    close() {
      delivery.close();
      transport.stop();
      onStatus("closed");
    },
  };
}

/** Watch the page and the network, and call kick() when the connection may need help. */
function watchPage(kick) {
  let hiddenAt = 0;
  const onVisibility = () => {
    if (document.visibilityState === "hidden") hiddenAt = Date.now();
    else kick({ fresh: hiddenAt && Date.now() - hiddenAt > HIDDEN_RECONNECT_MS });
  };
  const onOnline = () => kick({ fresh: true });
  const onOffline = () => kick({ offline: true });
  const onPageShow = (e) => e.persisted && kick({ fresh: true }); // back from the back/forward cache
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  window.addEventListener("pageshow", onPageShow);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("pageshow", onPageShow);
  };
}

function supabaseTransport({ room, role, name, me, onMessage, onStatus, onPeers }) {
  const topic = "gesture-room-" + room;
  let client = null;
  let channel = null;
  let up = false;
  let stopped = false;
  let opening = false;
  let attempt = 0;
  let retryTimer = null;
  let watchdog = null;
  let unwatch = null;
  let unheartbeat = null;

  async function dropChannel(ch) {
    if (!ch || !client) return;
    try {
      await Promise.race([client.removeChannel(ch), new Promise((r) => setTimeout(r, 3000))]);
    } catch {
      /* the channel can already be gone */
    }
    try {
      ch.teardown?.();
    } catch {
      /* ignore */
    }
    // If the leave message could not go out, the client still lists the channel,
    // and client.channel(topic) would give back the broken one.
    if (client.getChannels?.().includes(ch)) client.realtime._remove?.(ch);
  }

  function scheduleRetry(message) {
    if (stopped) return;
    up = false;
    const old = channel;
    channel = null;
    dropChannel(old);
    clearTimeout(retryTimer);
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      onStatus("offline");
      return; // the "online" event starts the next try
    }
    const base = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
    const waitMs = Math.round(base * (0.75 + Math.random() * 0.5));
    attempt++;
    onStatus("reconnecting", { attempt, waitMs, message });
    retryTimer = setTimeout(open, waitMs);
  }

  async function open({ fresh = false } = {}) {
    clearTimeout(retryTimer);
    retryTimer = null;
    if (stopped || opening) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      up = false;
      onStatus("offline");
      return;
    }
    opening = true;
    try {
      if (!up) onStatus(attempt ? "reconnecting" : "connecting", attempt ? { attempt, waitMs: 0 } : undefined);
      try {
        client = await getSupabase();
      } catch (e) {
        opening = false;
        return scheduleRetry(e.message);
      }
      if (stopped) return;
      const old = channel;
      channel = null;
      up = false;
      await dropChannel(old);
      if (fresh) {
        // A new socket: after a long sleep, the old one can look open but be dead.
        try {
          await client.realtime.disconnect();
        } catch {
          /* ignore */
        }
      }
      if (stopped) return;
      const ch = client.channel(topic, { config: { broadcast: { self: false, ack: false }, presence: { key: me } } });
      channel = ch;
      ch.on("broadcast", { event: "gesture" }, ({ payload }) => ch === channel && onMessage("gesture", payload));
      ch.on("broadcast", { event: "ack" }, ({ payload }) => ch === channel && onMessage("ack", payload));
      ch.on("broadcast", { event: "info" }, ({ payload }) => ch === channel && onMessage("info", payload));
      ch.on("broadcast", { event: "result" }, ({ payload }) => ch === channel && onMessage("result", payload));
      ch.on("broadcast", { event: "app" }, ({ payload }) => ch === channel && onMessage("app", payload));
      ch.on("presence", { event: "sync" }, () => {
        if (ch !== channel) return;
        const roles = [];
        const peers = [];
        for (const [key, metas] of Object.entries(ch.presenceState())) {
          if (key === me) continue;
          for (const m of metas) {
            roles.push(m.role);
            peers.push({ role: m.role, name: text(m.name, 60) });
          }
        }
        onPeers(roles, peers);
      });
      ch.subscribe(async (s, err) => {
        if (ch !== channel || stopped) return; // a message from an old channel
        if (s === "SUBSCRIBED") {
          up = true;
          attempt = 0;
          onStatus("connected");
          try {
            await ch.track({ role, name, since: Date.now() });
          } catch (e) {
            console.warn("Presence track failed", e);
          }
        } else if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
          scheduleRetry(err?.message || s);
        }
      });
    } finally {
      opening = false;
    }
  }

  function healthy() {
    return !!(up && channel && client && channel.state === "joined" && client.realtime.isConnected());
  }

  function kick({ fresh = false, offline = false } = {}) {
    if (stopped) return;
    if (offline) {
      up = false;
      onStatus("offline");
      return;
    }
    if (fresh || !healthy()) {
      attempt = 0;
      open({ fresh });
    }
  }

  return {
    kind: "supabase",
    start() {
      unwatch = watchPage(kick);
      unheartbeat = onHeartbeat((s) => {
        if (up && (s === "timeout" || s === "error" || s === "disconnected")) scheduleRetry("keep-alive " + s);
      });
      watchdog = setInterval(() => {
        if (stopped || opening) return;
        if (up && !healthy()) scheduleRetry("connection lost");
        else if (!up && !retryTimer && navigator.onLine !== false) open();
      }, WATCHDOG_MS);
      open();
    },
    async transmit(event, payload) {
      if (!channel || !up) return false;
      try {
        return (await channel.send({ type: "broadcast", event, payload })) === "ok";
      } catch (err) {
        console.warn("Send failed", err);
        return false;
      }
    },
    reconnect: () => kick({ fresh: true }),
    stop() {
      stopped = true;
      up = false;
      clearTimeout(retryTimer);
      clearInterval(watchdog);
      unwatch?.();
      unheartbeat?.();
      dropChannel(channel);
      channel = null;
    },
  };
}

// Local test relay (BroadcastChannel): tabs of one browser only.
// It has the same status events, so the reconnect display can be tested:
// set localStorage "gesture.testOffline" to "1" to make it act as if the network is down.
function localTransport({ room, role, name, me, onMessage, onStatus, onPeers }) {
  let bc = null;
  let timer = null;
  let up = false;
  const seen = new Map(); // id -> { role, at }
  let lastPeers = "";
  const testOffline = () => localStorage.getItem("gesture.testOffline") === "1";

  function reportPeers() {
    const now = Date.now();
    for (const [id, v] of seen) if (now - v.at > 5000) seen.delete(id);
    const peers = [...seen.values()].map((v) => ({ role: v.role, name: v.name || "" }));
    const roles = peers.map((v) => v.role);
    const key = peers.map((v) => v.role + ":" + v.name).sort().join(",");
    if (key !== lastPeers) {
      lastPeers = key;
      onPeers(roles, peers);
    }
  }

  function tick() {
    if (testOffline()) {
      if (up) onStatus("reconnecting", { attempt: 1, waitMs: 1000, message: "test offline" });
      up = false;
      return;
    }
    if (!up) {
      up = true;
      onStatus("connected", { local: true });
    }
    bc.postMessage({ type: "hello", from: me, role, name });
    reportPeers();
  }

  return {
    kind: "local",
    start() {
      bc = new BroadcastChannel("gesture-room-" + room);
      bc.onmessage = ({ data }) => {
        if (!data || data.from === me || !up) return;
        if (data.type === "hello") {
          seen.set(data.from, { role: data.role, name: text(data.name, 60), at: Date.now() });
          reportPeers();
        } else if (data.type === "bye") {
          seen.delete(data.from);
          reportPeers();
        } else if (data.type === "msg") onMessage(data.event, data.payload);
      };
      tick();
      timer = setInterval(tick, 1000);
    },
    async transmit(event, payload) {
      if (!up) return false;
      bc.postMessage({ type: "msg", event, from: me, payload });
      return true;
    },
    reconnect: () => tick(),
    stop() {
      clearInterval(timer);
      bc?.postMessage({ type: "bye", from: me });
      bc?.close();
      up = false;
    },
  };
}
