// Copied from SharpAxeMethod shared/delivery.js. Keep the two copies the same.
// Delivery: makes sure a gesture event reaches the display page once.
//
// The sender gives each event an id and keeps it until a receiver confirms it
// ("ack"). If no confirmation comes in time, the sender sends it again. While the
// connection is down, events wait in a queue and go out when it comes back.
// An event that is older than maxAgeMs is dropped: a command that arrives
// much later than the movement is worse than no command.
//
// The receiver confirms every event that has an id, and ignores an id that it
// saw before (a resent event runs only once).
//
// No browser code here, so the tests can run it in Node.

export const DELIVERY_DEFAULTS = {
  ackTimeoutMs: 1500, // wait this long for a confirmation before a resend
  maxAgeMs: 10000, // drop an event that is not confirmed after this time
  maxQueue: 20, // keep at most this many waiting events (the oldest go first)
  rememberIds: 300, // the receiver remembers this many ids to find duplicates
};

const ID_PATTERN = /^[A-Za-z0-9]{6,32}$/;
export const isEventId = (id) => typeof id === "string" && ID_PATTERN.test(id);

export function makeEventId() {
  const a = new Uint8Array(9);
  globalThis.crypto.getRandomValues(a);
  return Array.from(a, (b) => "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 56]).join("");
}

/**
 * @param {object} p
 * @param {(event: string, payload: object) => Promise<boolean>} p.transmit  send one message (true if it went out)
 * @param {() => boolean} p.isUp  true while the connection is up
 * @param {(payload: object) => void} p.deliver  called once for each new incoming event
 * @param {object} [p.options]  see DELIVERY_DEFAULTS
 * @param {() => number} [p.now]
 * @param {(fn: () => void, ms: number) => any} [p.setTimer]
 * @param {(t: any) => void} [p.clearTimer]
 */
export function createDelivery(p) {
  const o = { ...DELIVERY_DEFAULTS, ...(p.options || {}) };
  const now = p.now || Date.now;
  const setTimer = p.setTimer || setTimeout;
  const clearTimer = p.clearTimer || clearTimeout;
  const pending = new Map(); // id -> { payload, first, lastSent, tries, resolve, timer }
  const seen = new Map(); // id -> time (insertion order = age)

  function finish(id, result) {
    const item = pending.get(id);
    if (!item) return;
    pending.delete(id);
    clearTimer(item.timer);
    item.resolve({ ...result, tries: item.tries, ms: now() - item.first });
  }

  async function attempt(id) {
    const item = pending.get(id);
    if (!item) return;
    clearTimer(item.timer);
    const age = now() - item.first;
    if (age >= o.maxAgeMs) return finish(id, { delivered: false, reason: item.tries ? "no_confirmation" : "not_connected" });
    if (p.isUp()) {
      item.tries++;
      item.lastSent = now();
      let sent = false;
      try {
        sent = await p.transmit("gesture", item.payload);
      } catch {
        sent = false;
      }
      if (!pending.has(id)) return; // confirmed while sending
      if (!sent) item.tries--; // it did not go out; the next try is not a resend
    }
    // Try again after the ack timeout (or when flush() is called), but not after maxAge.
    const wait = Math.max(0, Math.min(o.ackTimeoutMs, o.maxAgeMs - (now() - item.first)));
    item.timer = setTimer(() => attempt(id), wait);
  }

  return {
    /** Send an event. Resolves with { delivered, reason?, tries, ms }. */
    send(payload) {
      const id = isEventId(payload.id) ? payload.id : makeEventId();
      const full = { ...payload, id };
      while (pending.size >= o.maxQueue) {
        const oldest = pending.keys().next().value;
        finish(oldest, { delivered: false, reason: "queue_full" });
      }
      return new Promise((resolve) => {
        pending.set(id, { payload: full, first: now(), lastSent: 0, tries: 0, resolve, timer: null });
        attempt(id);
      });
    },

    /** Call this for every incoming message. */
    receive(event, payload) {
      if (!payload || typeof payload !== "object") return;
      if (event === "ack") {
        if (isEventId(payload.id)) finish(payload.id, { delivered: true });
        return;
      }
      if (event !== "gesture") return;
      if (!isEventId(payload.id)) {
        p.deliver(payload); // a source without ids: no confirmation, no duplicate check
        return;
      }
      p.transmit("ack", { id: payload.id }).catch?.(() => {});
      if (seen.has(payload.id)) return;
      seen.set(payload.id, now());
      while (seen.size > o.rememberIds) seen.delete(seen.keys().next().value);
      p.deliver(payload);
    },

    /** Send the waiting events now (call when the connection comes back). */
    flush() {
      for (const id of [...pending.keys()]) attempt(id);
    },

    /** Number of events that wait for a confirmation. */
    get waiting() {
      return pending.size;
    },

    close() {
      for (const id of [...pending.keys()]) finish(id, { delivered: false, reason: "closed" });
    },
  };
}
