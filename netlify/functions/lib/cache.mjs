import crypto from "node:crypto";
import { openScopedBlobStore } from "./blob-store.mjs";

export const CACHE_TTL_MS = {
  STORY: 30 * 24 * 60 * 60 * 1000,           // 30 days
  VISION: 14 * 24 * 60 * 60 * 1000,          // 14 days
  CHAT: 30 * 24 * 60 * 60 * 1000,            // 30 days
  DISCOGS_RELEASE: 14 * 24 * 60 * 60 * 1000, // 14 days
  DISCOGS_SEARCH: 12 * 60 * 60 * 1000,       // 12 hours
  STREAM: 30 * 24 * 60 * 60 * 1000,          // 30 days
  PRICES: 18 * 60 * 60 * 1000                // 18 hours
};

// Warm-instance in-memory fallback / L1 cache (bounded to prevent unbounded growth)
const MEMORY_CACHE = new Map();
const MAX_MEMORY_ENTRIES = 250;

function memGet(key) {
  const rec = MEMORY_CACHE.get(key);
  if (!rec) return null;
  if (rec.expiresAt && Date.now() > rec.expiresAt) {
    MEMORY_CACHE.delete(key);
    return null;
  }
  return rec;
}

function memSet(key, record) {
  if (MEMORY_CACHE.size >= MAX_MEMORY_ENTRIES && !MEMORY_CACHE.has(key)) {
    const oldestKey = MEMORY_CACHE.keys().next().value;
    if (oldestKey !== undefined) MEMORY_CACHE.delete(oldestKey);
  }
  MEMORY_CACHE.set(key, record);
}

export function clearMemoryCache() {
  MEMORY_CACHE.clear();
}

export function normalizeCacheToken(str) {
  return String(str || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function hashCacheKey(...parts) {
  const h = crypto.createHash("sha256");
  for (const part of parts) {
    h.update(String(part ?? ""));
    h.update("\u001f");
  }
  return h.digest("hex").slice(0, 28);
}

export async function openSharedCacheStore(reqUrl = "", injectedStore = null, storeFactory = null) {
  if (injectedStore) return injectedStore;
  try {
    return await openScopedBlobStore("endgroove-cache", { reqUrl, storeFactory });
  } catch {
    return null;
  }
}

export async function readCacheEntry(store, key, { forceRefresh = false, useMemoryL1 = true } = {}) {
  if (!key || forceRefresh) {
    return { hit: false, value: null, cachedAt: null };
  }
  if (useMemoryL1) {
    const local = memGet(key);
    if (local) {
      return { hit: true, value: local.value, cachedAt: local.cachedAt || null };
    }
  }
  if (!store || typeof store.get !== "function") {
    return { hit: false, value: null, cachedAt: null };
  }
  try {
    const raw = await store.get(key, { type: "json" });
    if (!raw || typeof raw !== "object" || raw.value === undefined) {
      return { hit: false, value: null, cachedAt: null };
    }
    if (raw.expiresAt && Date.now() > Number(raw.expiresAt)) {
      return { hit: false, value: null, cachedAt: null };
    }
    if (useMemoryL1) memSet(key, raw);
    return { hit: true, value: raw.value, cachedAt: raw.cachedAt || null };
  } catch {
    return { hit: false, value: null, cachedAt: null };
  }
}

export async function writeCacheEntry(store, key, value, { ttlMs = CACHE_TTL_MS.STORY, useMemoryL1 = true } = {}) {
  if (!key || value === undefined) return false;
  const now = Date.now();
  const record = {
    v: 1,
    cachedAt: now,
    expiresAt: now + Math.max(60_000, Number(ttlMs) || CACHE_TTL_MS.STORY),
    value
  };
  if (useMemoryL1) memSet(key, record);
  if (!store || typeof store.setJSON !== "function") return true;
  try {
    await store.setJSON(key, record);
    return true;
  } catch {
    return false;
  }
}
