// settings.js — the visitor's model settings: router, model and key (spec section 4, BYOK).
//
// The profile lives in origin-scoped browser storage and nowhere else. It is never read from
// the page URL, never written to a published file, and the visitor can delete it.

import { isLoopback } from "./manifest.js";

const STORAGE_KEY = "oaw.model-settings.v1";

function memoryStorage() {
  const map = new Map();
  return { getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) };
}

export class ModelSettings {
  constructor({ storage } = {}) {
    let chosen = storage;
    if (!chosen) { try { chosen = globalThis.localStorage || null; } catch { chosen = null; } }
    this.storage = chosen || memoryStorage();
  }

  // { baseUrl, model, key } or null. Missing parts fall back to what the site publishes.
  get() {
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const value = JSON.parse(raw);
      return { baseUrl: String(value.baseUrl || ""), model: String(value.model || ""), key: String(value.key || "") };
    } catch { return null; }
  }

  save({ baseUrl = "", model = "", key = "" } = {}) {
    const cleanUrl = String(baseUrl).trim().replace(/\/$/, "");
    if (cleanUrl) {
      let parsed;
      try { parsed = new URL(cleanUrl); } catch { throw new Error("The provider address is not a URL."); }
      if (parsed.username || parsed.password) throw new Error("Do not put a key or password in the provider address.");
      if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback(parsed.hostname))) throw new Error("The provider address must be https, or http on this computer.");
    }
    this.storage.setItem(STORAGE_KEY, JSON.stringify({ baseUrl: cleanUrl, model: String(model).trim(), key: String(key).trim() }));
    return this.get();
  }

  clear() { this.storage.removeItem(STORAGE_KEY); }
}

// The active inference path: the visitor's own router when they entered one, else the one the
// top site publishes. Only the top site's manifest is consulted: a peer's manifest never is.
export function selectRouter(topManifest, profile) {
  const declared = topManifest?.llm_router || {};
  const published = String(declared.byok_router || declared.base_url || "").replace(/\/$/, "");
  const baseUrl = profile?.baseUrl || published;
  let requiresKey = declared.requires_key !== false;
  if (profile?.baseUrl) { try { requiresKey = !isLoopback(new URL(profile.baseUrl).hostname); } catch { requiresKey = true; } }
  return {
    baseUrl, key: profile?.key || "", requiresKey,
    model: profile?.model || "",
    source: profile?.baseUrl ? "visitor" : "site",
  };
}
