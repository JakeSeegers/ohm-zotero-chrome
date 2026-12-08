// Supabase client for the extension. The library is in lib/vendor/supabase.js (loaded by
// offscreen.html with a script tag): an extension cannot load code from the internet.

import { CONFIG } from './config.js';

let client = null;
const heartbeatListeners = new Set();

export function supabaseConfigured() {
  return !!(CONFIG.supabaseUrl && CONFIG.supabasePublishableKey);
}

/** Listen to the Realtime keep-alive results: "sent", "ok", "error", "timeout", "disconnected". */
export function onHeartbeat(fn) {
  heartbeatListeners.add(fn);
  return () => heartbeatListeners.delete(fn);
}

export async function getSupabase() {
  if (!supabaseConfigured()) throw new Error('Supabase is not configured in lib/gesture/config.js.');
  if (client) return client;
  const lib = globalThis.supabase;
  if (!lib?.createClient) throw new Error('The Supabase library did not load.');
  client = lib.createClient(CONFIG.supabaseUrl, CONFIG.supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    realtime: {
      params: { eventsPerSecond: 20 },
      // The keep-alive timer runs in a Web Worker. An extension may only start a worker from
      // its own files, so the worker is a file here and not the library's built-in blob.
      worker: true,
      workerUrl: chrome.runtime.getURL('lib/gesture/keepalive-worker.js'),
      heartbeatIntervalMs: 15000
    }
  });
  client.realtime.onHeartbeat?.((s) => heartbeatListeners.forEach((fn) => fn(s)));
  return client;
}
