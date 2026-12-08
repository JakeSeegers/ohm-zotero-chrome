// Copied from SharpAxeMethod shared/relay-status.js. Keep the two copies the same.
// Text for the relay status pill. Shared by the phone page and the display page.
// No browser code here, so the tests can run it.

const SLOW_AFTER = 6; // failed tries before the long warning

/**
 * @param {string} status  connecting | connected | reconnecting | offline | closed
 * @param {object} [detail]  { attempt, waitMs, message } for reconnecting
 * @param {string} [kind]  "supabase" or "local"
 * @returns {{ state: string, text: string, title?: string, warn?: string }}
 */
export function statusText(status, detail = {}, kind = "supabase") {
  const local = kind === "local" ? " (local test)" : "";
  switch (status) {
    case "connected":
      return { state: "ok", text: "Relay connected" + local };
    case "connecting":
      return { state: "warn", text: "Connecting…" };
    case "reconnecting": {
      const n = detail?.attempt || 1;
      const secs = detail?.waitMs ? ` in ${Math.max(1, Math.round(detail.waitMs / 1000))} s` : "";
      return {
        state: n >= SLOW_AFTER ? "error" : "warn",
        text: `Reconnecting${secs}…`,
        title: `Try ${n}${detail?.message ? ": " + detail.message : ""}. Select to try now.`,
        warn:
          n === SLOW_AFTER && kind === "supabase"
            ? "The relay cannot connect. Examine the network. If this continues, open the Supabase dashboard: a free project is paused after a week with no use."
            : undefined,
      };
    }
    case "offline":
      return { state: "error", text: "No network", title: "The relay connects again when the network comes back." };
    default:
      return { state: "idle", text: "Not connected" };
  }
}
