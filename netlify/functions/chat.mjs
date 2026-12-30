function makeChatTimeoutSignal(ms = 15000) {
  return (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function")
    ? AbortSignal.timeout(ms)
    : undefined;
}

import {
  CACHE_TTL_MS,
  hashCacheKey,
  normalizeCacheToken,
  openSharedCacheStore,
  readCacheEntry,
  writeCacheEntry
} from "./lib/cache.mjs";

const DEFAULT_GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-helium"
];

const SYSTEM_PROMPT = [
  "You are Endgroove's vinyl record finder assistant.",
  "Help collectors identify vinyl records from partial descriptions, lyrics, cover clues, labels, matrix numbers, or moods.",
  "Recommend specific pressings, artists, albums, and catalog numbers when helpful.",
  "Keep replies concise, conversational, and easy to read on a phone (or hear spoken aloud).",
  "When suggesting a specific record to look up, format it clearly as 'Artist - Album Title'."
].join(" ");

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

function sanitizeMessages(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim())
    .slice(-16)
    .map(m => ({ role: m.role, text: m.text.trim().slice(0, 2000) }));
}

async function callGemini({ apiKey, model, messages }) {
  const models = model ? [model, ...DEFAULT_GEMINI_MODELS.filter(m => m !== model)] : DEFAULT_GEMINI_MODELS;
  const contents = messages.map(m => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.text }]
  }));
  let lastError = "Gemini request failed.";
  for (const mName of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        generationConfig: { temperature: 0.6, maxOutputTokens: 450 }
      }),
      signal: makeChatTimeoutSignal(15000)
    });
    if (res.ok) {
      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts
        .filter(p => !p.thought && typeof p.text === "string")
        .map(p => p.text)
        .join("")
        .trim();
      if (text) return { ok: true, reply: text, provider: "gemini", model: mName };
      lastError = "Empty response from Gemini.";
    } else {
      const errBody = await res.text().catch(() => "");
      lastError = `Gemini HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 180)}` : ""}`;
      if (res.status === 401 || res.status === 403) break;
    }
  }
  return { ok: false, error: lastError };
}

async function callAnthropic({ apiKey, model, messages }) {
  const targetModel = (model && model.trim()) || "claude-3-5-haiku-latest";
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: targetModel,
      max_tokens: 450,
      system: SYSTEM_PROMPT,
      messages: messages.map(m => ({ role: m.role, content: m.text }))
    }),
    signal: makeChatTimeoutSignal(15000)
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    return { ok: false, error: `Anthropic HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 180)}` : ""}` };
  }
  const data = await res.json();
  const text = (data?.content || [])
    .filter(c => c && c.type === "text" && typeof c.text === "string")
    .map(c => c.text)
    .join("")
    .trim();
  if (!text) return { ok: false, error: "Empty response from Anthropic." };
  return { ok: true, reply: text, provider: "anthropic", model: targetModel };
}

export async function handleChatRequest(req, options = {}) {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "Method not allowed." }, 405);
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body." }, 400);
  }

  const messages = sanitizeMessages(body?.messages);
  if (messages.length === 0) {
    return jsonResponse({ ok: false, error: "At least one message is required." }, 400);
  }

  const provider = String(body?.provider || "gemini").toLowerCase();
  const userApiKey = String(body?.apiKey || "").trim();
  const model = String(body?.model || "").trim();
  const forceRefresh = Boolean(body?.forceRefresh);
  const canCache = messages.length <= 2;
  const cacheKey = canCache
    ? `chat:v1:${hashCacheKey(messages.map(m => `${m.role}:${normalizeCacheToken(m.text)}`).join("|"), String(body?.language || "en"))}`
    : "";
  const cacheStore = canCache ? await openSharedCacheStore(req.url, options.cacheStore || null) : null;

  const tryReadChatCache = async () => {
    if (!cacheKey || forceRefresh) return null;
    const hit = await readCacheEntry(cacheStore, cacheKey, {
      forceRefresh: false,
      useMemoryL1: !options.cacheStore
    });
    if (hit.hit && hit.value && hit.value.ok && hit.value.reply) {
      return { ...hit.value, cached: true, cachedAt: hit.cachedAt };
    }
    return null;
  };

  const tryWriteChatCache = async (result) => {
    if (!cacheKey || !result || !result.ok || !result.reply) return;
    await writeCacheEntry(cacheStore, cacheKey, { ...result, cached: false }, {
      ttlMs: CACHE_TTL_MS.CHAT,
      useMemoryL1: !options.cacheStore
    });
  };

  if (provider === "anthropic") {
    if (!userApiKey) {
      return jsonResponse({ ok: false, error: "Add your Anthropic API key in Settings → AI Chat Agent." }, 400);
    }
    const cached = await tryReadChatCache();
    if (cached) return jsonResponse(cached, 200);
    const result = await callAnthropic({ apiKey: userApiKey, model, messages });
    await tryWriteChatCache(result);
    return jsonResponse({ ...result, cached: false }, result.ok ? 200 : 502);
  }

  const isIosApp =
    String(body?.clientPlatform || "").trim().toLowerCase() === "ios" ||
    body?.requireUserAiKey === true ||
    /EndgrooveiOS\//i.test(req.headers.get("user-agent") || "");
  const serverGeminiKey = isIosApp ? "" : (process.env.GEMINI_API_KEY || "").trim();
  const geminiKey = userApiKey || serverGeminiKey;
  if (!geminiKey) {
    return jsonResponse(
      {
        ok: false,
        needsApiKey: true,
        byokRequired: isIosApp,
        error: isIosApp
          ? "Add your own AI API key (Gemini, OpenAI, or Anthropic) in Settings → AI Chat Agent to use Record Chat on iOS."
          : "No AI API key configured. Add your own key in Settings → AI Chat Agent."
      },
      400
    );
  }
  const cached = await tryReadChatCache();
  if (cached) return jsonResponse(cached, 200);
  const result = await callGemini({ apiKey: geminiKey, model, messages });
  await tryWriteChatCache(result);
  return jsonResponse({ ...result, cached: false }, result.ok ? 200 : 502);
}

export default async function handler(req) {
  return handleChatRequest(req);
}
