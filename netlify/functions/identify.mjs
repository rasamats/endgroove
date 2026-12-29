import crypto from "node:crypto";
import { openScopedBlobStore } from "./lib/blob-store.mjs";
import {
  CACHE_TTL_MS,
  hashCacheKey,
  normalizeCacheToken,
  openSharedCacheStore,
  readCacheEntry,
  writeCacheEntry
} from "./lib/cache.mjs";
import { verifyToken } from "./auth.mjs";

export const FREE_MONTHLY_AI_SCANS = 15;
const _memoryQuotaStore = new Map();

export function resetQuotaMemoryForTests() {
  _memoryQuotaStore.clear();
}

function getQuotaMonthKey(now = new Date()) {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function getQuotaResetDate(now = new Date()) {
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return nextMonth.toISOString().slice(0, 10);
}

async function openQuotaStore(reqUrl, injectedStore = null) {
  if (injectedStore) return injectedStore;
  try {
    const store = await openScopedBlobStore("endgroove-quotas", reqUrl);
    if (store && typeof store.get === "function" && typeof store.setJSON === "function") {
      return store;
    }
  } catch {}
  return {
    async get(key) {
      return _memoryQuotaStore.has(key) ? _memoryQuotaStore.get(key) : null;
    },
    async setJSON(key, val) {
      _memoryQuotaStore.set(key, val);
    }
  };
}

function resolveQuotaSubject(req, body) {
  const rawAuth = String(body?.authToken || req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (rawAuth) {
    const verified = verifyToken(rawAuth);
    if (verified && verified.sub) {
      return `acct:${String(verified.sub).trim().toLowerCase()}`;
    }
  }
  const clientId = String(body?.clientQuotaId || req.headers.get("x-endgroove-client-id") || "")
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 80);
  if (clientId) return `client:${clientId}`;
  const fwd = String(req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  if (fwd) {
    const h = crypto.createHash("sha256").update(fwd).digest("hex").slice(0, 16);
    return `ip:${h}`;
  }
  return "anon:default";
}

function isProAccount(subject, body) {
  if (String(body?.subscriptionTier || "").trim().toLowerCase() === "pro") return true;
  const allowlist = String(process.env.ENDGROOVE_PRO_ACCOUNTS || "")
    .split(",")
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  if (!allowlist.length) return false;
  const cleanSub = subject.replace(/^acct:/, "").toLowerCase();
  return allowlist.includes(cleanSub);
}

async function readQuotaRecord(store, blobKey) {
  try {
    const rec = await store.get(blobKey, { type: "json" });
    if (rec && typeof rec === "object") return rec;
  } catch {
    if (_memoryQuotaStore.has(blobKey)) return _memoryQuotaStore.get(blobKey);
  }
  return { used: 0, updatedAt: 0 };
}

async function writeQuotaRecord(store, blobKey, rec) {
  try {
    await store.setJSON(blobKey, rec);
  } catch {
    _memoryQuotaStore.set(blobKey, rec);
  }
}

function buildQuotaPayload({ tier, used, limit, month, resetDate }) {
  const safeUsed = Math.max(0, Number(used) || 0);
  if (tier === "byok" || tier === "pro") {
    return {
      tier,
      used: safeUsed,
      limit: null,
      remaining: null,
      unlimited: true,
      month,
      resetDate
    };
  }
  const safeLimit = Number(limit) || FREE_MONTHLY_AI_SCANS;
  return {
    tier: "free",
    used: safeUsed,
    limit: safeLimit,
    remaining: Math.max(0, safeLimit - safeUsed),
    unlimited: false,
    month,
    resetDate
  };
}

const USER_AGENT = "EndgrooveApp/1.0 (+https://endgroove.netlify.app)";

// Cost-first Google Gemini vision chain: try fast/low-cost model first, escalate only on fallback
const DEFAULT_VISION_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-helium",
  "gemini-4-neon"
];

// Fast, low-cost text generation chain for liner-notes story mode
const DEFAULT_GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-helium"
];

function getGeminiModelCandidates({ isVision = false } = {}) {
  const customVision = isVision ? (process.env.GEMINI_VISION_MODEL || "").trim() : "";
  const custom = (process.env.GEMINI_MODEL || "").trim();
  const base = isVision ? DEFAULT_VISION_MODELS : DEFAULT_GEMINI_MODELS;
  const list = [customVision, custom, ...base];
  return [...new Set(list.filter(Boolean))];
}

function buildDiscogsAuth({ token, oauthToken, oauthTokenSecret }) {
  const consumerKey = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
  const consumerSecret = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();
  if (oauthToken && oauthTokenSecret && consumerKey && consumerSecret) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const timestamp = String(Math.floor(Date.now() / 1000));
    return `OAuth oauth_consumer_key="${consumerKey}", oauth_nonce="${nonce}", oauth_token="${oauthToken}", oauth_signature="${consumerSecret}&${oauthTokenSecret}", oauth_signature_method="PLAINTEXT", oauth_timestamp="${timestamp}"`;
  }
  if (token) return `Discogs token=${String(token).trim()}`;
  if (consumerKey && consumerSecret) return `Discogs key=${consumerKey}, secret=${consumerSecret}`;
  return "";
}

function parseScore(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const m = v.match(/(\d+(?:\.\d+)?)/);
    if (m) return parseFloat(m[1]);
  }
  return 8.5;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function extractResponseText(gemData) {
  const parts = gemData?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) return "";
  // Skip internal reasoning/thought parts emitted by thinking-enabled models
  const visible = parts
    .filter(p => p && !p.thought && typeof p.text === "string" && p.text.trim())
    .map(p => p.text)
    .join("\n")
    .trim();
  if (visible) return visible;
  const firstText = parts.find(p => p && typeof p.text === "string");
  return firstText ? firstText.text.trim() : "";
}

function parseGeminiJson(rawText) {
  const cleaned = String(rawText || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  if (!cleaned) throw new Error("Empty model response");
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw e;
  }
}

async function callUserProviderJson({ provider, apiKey, model = "", baseUrl = "", prompt = "", imageBase64 = "", mimeType = "image/jpeg", secondaryImageBase64 = "", secondaryMimeType = "image/jpeg", storyMode = false }) {
  const cleanProvider = String(provider || "").trim().toLowerCase();
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) return { ok: false, error: "Missing user AI API key", status: 400 };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), storyMode ? 18000 : 20000);
  try {
    if (cleanProvider === "anthropic") {
      const targetModel = String(model || "").trim() || "claude-3-5-sonnet-latest";
      const content = [];
      if (imageBase64) {
        content.push({
          type: "image",
          source: { type: "base64", media_type: mimeType || "image/jpeg", data: imageBase64 }
        });
      }
      if (secondaryImageBase64) {
        content.push({
          type: "image",
          source: { type: "base64", media_type: secondaryMimeType || "image/jpeg", data: secondaryImageBase64 }
        });
      }
      content.push({ type: "text", text: prompt });
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": cleanKey,
          "anthropic-version": "2023-06-01"
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: targetModel,
          max_tokens: storyMode ? 1800 : 1200,
          temperature: storyMode ? 0.35 : 0.2,
          messages: [{ role: "user", content }]
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, error: (data.error && data.error.message) || `Anthropic HTTP ${res.status}`, status: res.status };
      }
      const rawText = Array.isArray(data.content)
        ? data.content.filter(c => c && c.type === "text" && c.text).map(c => c.text).join("\n").trim()
        : "";
      const info = parseGeminiJson(rawText);
      if (!info) return { ok: false, error: "Anthropic returned invalid JSON", status: 502 };
      return { ok: true, model: targetModel, info };
    }

    if (cleanProvider === "openai" || cleanProvider === "custom") {
      const defaultBase = "https://api.openai.com/v1";
      const rawBase = cleanProvider === "custom" ? String(baseUrl || "").trim() : defaultBase;
      const cleanBase = rawBase.replace(/\/+$/, "");
      if (!cleanBase || !/^https?:\/\//i.test(cleanBase)) {
        return { ok: false, error: "Invalid custom AI base URL", status: 400 };
      }
      const endpoint = cleanBase.endsWith("/chat/completions") ? cleanBase : `${cleanBase}/chat/completions`;
      const targetModel = String(model || "").trim() || "gpt-4o-mini";
      const userContent = imageBase64
        ? [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: `data:${mimeType || "image/jpeg"};base64,${imageBase64}` } },
            ...(secondaryImageBase64 ? [{ type: "image_url", image_url: { url: `data:${secondaryMimeType || "image/jpeg"};base64,${secondaryImageBase64}` } }] : [])
          ]
        : prompt;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${cleanKey}`
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: targetModel,
          temperature: storyMode ? 0.35 : 0.2,
          max_tokens: storyMode ? 1800 : 1200,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: userContent }]
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, error: (data.error && data.error.message) || `${cleanProvider} HTTP ${res.status}`, status: res.status };
      }
      const rawText = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
      const info = parseGeminiJson(rawText);
      if (!info) return { ok: false, error: `${cleanProvider} returned invalid JSON`, status: 502 };
      return { ok: true, model: targetModel, info };
    }

    return { ok: false, error: `Unsupported AI provider: ${cleanProvider}`, status: 400 };
  } catch (err) {
    return { ok: false, error: (err && err.message) || "User AI provider request failed", status: 502 };
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiWithFallback({ geminiKey, parts, isVision = false, fastMode = false, storyMode = false, preferredModel = "" }) {
  const baseModels = getGeminiModelCandidates({ isVision });
  const pref = String(preferredModel || "").trim();
  const models = pref ? [pref, ...baseModels.filter(m => m !== pref)] : baseModels;
  let lastError = "Gemini API request failed";
  let lastStatus = 502;
  const deadline = Date.now() + (fastMode ? 20000 : (storyMode ? 20000 : 22000));

  for (const model of models) {
    const remainingMs = deadline - Date.now();
    if (remainingMs < 1500) break;
    const perModelTimeout = Math.min(remainingMs, fastMode ? 7500 : (storyMode ? 12000 : (isVision ? 10000 : 9000)));
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const baseGenConfig = {
      responseMimeType: "application/json",
      ...(fastMode
        ? { maxOutputTokens: 1200, temperature: 0.2, thinkingConfig: { thinkingBudget: 0 } }
        : (storyMode
          ? { maxOutputTokens: 1800, temperature: 0.35, thinkingConfig: { thinkingBudget: 0 } }
          : {}))
    };
    try {
      let gemRes = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: baseGenConfig
          })
        },
        perModelTimeout
      );

      let gemData = await gemRes.json().catch(() => ({}));
      // If a model rejects thinkingConfig with HTTP 400, retry once without thinkingConfig
      if (!gemRes.ok && gemRes.status === 400 && baseGenConfig.thinkingConfig) {
        const retryRemaining = deadline - Date.now();
        if (retryRemaining >= 1500) {
          const retryConfig = {
            responseMimeType: "application/json",
            maxOutputTokens: baseGenConfig.maxOutputTokens || 1200,
            temperature: typeof baseGenConfig.temperature === "number" ? baseGenConfig.temperature : 0.2
          };
          gemRes = await fetchWithTimeout(
            url,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ parts }],
                generationConfig: retryConfig
              })
            },
            Math.min(retryRemaining, storyMode ? 10000 : 7500)
          );
          gemData = await gemRes.json().catch(() => ({}));
        }
      }

      if (!gemRes.ok) {
        const msg = (gemData.error && gemData.error.message) || `Gemini API error (${gemRes.status})`;
        lastError = `${model}: ${msg}`;
        lastStatus = gemRes.status;
        if ([400, 404, 429, 500, 502, 503, 504].includes(gemRes.status)) {
          continue;
        }
        break;
      }

      const rawText = extractResponseText(gemData);
      const info = parseGeminiJson(rawText);
      if (info && typeof info === "object") {
        return { ok: true, info, model };
      }
      lastError = `${model}: returned non-object JSON`;
    } catch (err) {
      const isAbort = err && (err.name === "AbortError" || /aborted/i.test(String(err.message)));
      lastError = `${model}: ${isAbort ? "request timed out" : (err.message || "request failed")}`;
      lastStatus = isAbort ? 504 : 502;
    }
  }

  return { ok: false, error: lastError, status: lastStatus };
}

async function recognizeAudioWithAudD(audioBase64) {
  const apiToken = (process.env.AUDD_API_TOKEN || "").trim();
  if (!apiToken || !audioBase64) return null;
  const cleanBase64 = String(audioBase64).replace(/^data:[^;]+;base64,/, "").trim();
  if (!cleanBase64) return null;
  try {
    const form = new URLSearchParams();
    form.set("api_token", apiToken);
    form.set("audio", cleanBase64);
    form.set("return", "apple_music,spotify");
    const res = await fetchWithTimeout(
      "https://api.audd.io/",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT },
        body: form.toString()
      },
      10000
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    const r = data && data.status === "success" ? data.result : null;
    if (!r || !r.artist || (!r.album && !r.title)) return null;
    return {
      artist: String(r.artist).trim(),
      title: String(r.album || r.title).trim(),
      trackTitle: String(r.title || "").trim(),
      year: r.release_date ? String(r.release_date).slice(0, 4) : "",
      label: String(r.label || "").trim(),
      appleMusicUrl: r.apple_music && r.apple_music.url ? String(r.apple_music.url) : ""
    };
  } catch (e) {
    return null;
  }
}

async function fetchItunesEnrichment(artist, title, timeoutMs = 2800) {
  try {
    const itRes = await fetchWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(`${artist} ${title}`)}&entity=album&limit=3`,
      {},
      timeoutMs
    );
    if (!itRes.ok) return null;
    const itData = await itRes.json().catch(() => ({}));
    const hit = (itData.results && itData.results[0]) || null;
    if (!hit) return null;
    return {
      albumUrl: hit.collectionViewUrl || null,
      artistUrl: hit.artistViewUrl || null,
      albumId: hit.collectionId ? String(hit.collectionId) : null,
      artistId: hit.artistId ? String(hit.artistId) : null,
      cover: hit.artworkUrl100 ? hit.artworkUrl100.replace("100x100", "600x600") : null
    };
  } catch (e) {
    return null;
  }
}

async function fetchDiscogsSearchHit(artist, title, authOpts, timeoutMs = 2800) {
  try {
    const dHeaders = { "User-Agent": USER_AGENT, "Accept": "application/vnd.discogs.v2.discogs+json" };
    const auth = buildDiscogsAuth(authOpts);
    if (auth) dHeaders["Authorization"] = auth;
    const dRes = await fetchWithTimeout(
      `https://api.discogs.com/database/search?q=${encodeURIComponent(`${artist} ${title}`)}&type=release&format=vinyl&per_page=3`,
      { headers: dHeaders },
      timeoutMs
    );
    if (!dRes.ok) return null;
    const dData = await dRes.json().catch(() => ({}));
    return (dData.results && dData.results[0]) || null;
  } catch (e) {
    return null;
  }
}

async function fetchDiscogsReleaseFallback(releaseId, authOpts) {
  if (!releaseId) return null;
  try {
    const dHeaders = { "User-Agent": USER_AGENT, "Accept": "application/vnd.discogs.v2.discogs+json" };
    const auth = buildDiscogsAuth(authOpts);
    if (auth) dHeaders["Authorization"] = auth;
    const res = await fetchWithTimeout(
      `https://api.discogs.com/releases/${encodeURIComponent(String(releaseId))}`,
      { headers: dHeaders },
      5000
    );
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch (e) {
    return null;
  }
}

async function fetchWikipediaExtractForLang(artist, title, wikiLang) {
  const safeLang = /^[a-z]{2,3}$/i.test(String(wikiLang || "")) ? String(wikiLang).toLowerCase() : "en";
  const base = `https://${safeLang}.wikipedia.org/w/api.php`;
  const cleanTitle = String(title || "").trim();
  const cleanArtist = String(artist || "").replace(/\s*\(\d+\)$/, "").trim();
  const searchQueries = [
    `${cleanTitle} ${cleanArtist} album`,
    `${cleanTitle} (${cleanArtist} album)`,
    `${cleanTitle} ${cleanArtist}`
  ];

  const headers = { "User-Agent": USER_AGENT, "Accept": "application/json" };
  let pageTitle = null;

  for (const q of searchQueries) {
    try {
      const sUrl = `${base}?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=5&format=json`;
      const sRes = await fetchWithTimeout(sUrl, { headers }, 4500);
      if (!sRes.ok) continue;
      const sData = await sRes.json().catch(() => ({}));
      const hits = sData?.query?.search || [];
      if (!hits.length) continue;

      const titleLower = cleanTitle.toLowerCase();
      const artistLower = cleanArtist.toLowerCase();
      const scored = hits.map(h => {
        const t = String(h.title || "").toLowerCase();
        const sn = String(h.snippet || "").toLowerCase();
        let score = 0;
        if (t.includes(titleLower)) score += 4;
        if (t.includes("album") || sn.includes("album") || sn.includes("альбом") || sn.includes("álbum")) score += 3;
        if (artistLower && (t.includes(artistLower) || sn.includes(artistLower))) score += 3;
        if (t.includes("(song)") || t.includes("(film)") || t.includes("(novel)")) score -= 5;
        return { title: h.title, score };
      }).sort((a, b) => b.score - a.score);

      if (scored[0] && scored[0].score >= 3) {
        pageTitle = scored[0].title;
        break;
      }
    } catch (e) {}
  }

  if (!pageTitle) return null;

  try {
    const eUrl = `${base}?action=query&prop=extracts|info&inprop=url&exintro=1&explaintext=1&redirects=1&titles=${encodeURIComponent(pageTitle)}&format=json`;
    const eRes = await fetchWithTimeout(eUrl, { headers }, 4500);
    if (!eRes.ok) return null;
    const eData = await eRes.json().catch(() => ({}));
    const pages = eData?.query?.pages || {};
    const page = Object.values(pages)[0];
    if (!page || page.missing || !page.extract) return null;
    const paragraphs = String(page.extract)
      .split(/\n+/)
      .map(p => p.trim())
      .filter(p => p.length > 35)
      .slice(0, 3);
    if (!paragraphs.length) return null;
    return {
      title: page.title || pageTitle,
      url: page.fullurl || `https://${safeLang}.wikipedia.org/wiki/${encodeURIComponent(pageTitle.replace(/ /g, "_"))}`,
      paragraphs,
      lang: safeLang
    };
  } catch (e) {
    return null;
  }
}

function describeLanguage(language) {
  const raw = String(language || "en").trim();
  const shortLang = raw.split("-")[0].toLowerCase() || "en";
  try {
    const names = new Intl.DisplayNames(["en"], { type: "language" });
    const full = names.of(shortLang);
    if (full && full.toLowerCase() !== shortLang) return `${full} (${shortLang})`;
  } catch (e) {}
  return shortLang;
}

async function fetchWikipediaAlbumStory(artist, title, language) {
  const shortLang = String(language || "en").split("-")[0].toLowerCase();
  if (shortLang && shortLang !== "en") {
    const localized = await fetchWikipediaExtractForLang(artist, title, shortLang);
    if (localized) return localized;
  }
  return await fetchWikipediaExtractForLang(artist, title, "en");
}

function buildFallbackStoryAlbum({
  reqArtist,
  reqTitle,
  reqYear,
  reqLabel,
  reqCatalogNo,
  reqReleaseId,
  language,
  wiki,
  discogsRel,
  discogsHit,
  itunes
}) {
  const relId = reqReleaseId ? String(reqReleaseId) : (discogsHit && discogsHit.id ? String(discogsHit.id) : "");
  const masterId = (discogsRel && discogsRel.master_id)
    ? String(discogsRel.master_id)
    : (discogsHit && discogsHit.master_id ? String(discogsHit.master_id) : "");
  const id = relId ? `discogs-${relId}` : `scan-${Date.now()}`;

  const year = String(
    (discogsRel && (discogsRel.year || discogsRel.released)) ||
    reqYear ||
    (discogsHit && discogsHit.year) ||
    "Unknown"
  );
  const label =
    (discogsRel && Array.isArray(discogsRel.labels) && discogsRel.labels[0] && discogsRel.labels[0].name) ||
    reqLabel ||
    (discogsHit && Array.isArray(discogsHit.label) ? discogsHit.label[0] : "Vinyl LP");
  const catalogNo =
    (discogsRel && Array.isArray(discogsRel.labels) && discogsRel.labels[0] && discogsRel.labels[0].catno && discogsRel.labels[0].catno !== "none" ? discogsRel.labels[0].catno : "") ||
    reqCatalogNo ||
    (discogsHit && discogsHit.catno) ||
    (relId ? `r${relId}` : "LP");

  const genres = []
    .concat(Array.isArray(discogsRel?.genres) ? discogsRel.genres : [])
    .concat(Array.isArray(discogsRel?.styles) ? discogsRel.styles : []);
  const genre = genres.slice(0, 2).join(" · ") || "Vinyl";

  const discogsCleanImages = (discogsRel && Array.isArray(discogsRel.images))
    ? discogsRel.images
        .map(im => ({ type: String((im && im.type) || ""), uri: String((im && (im.uri || im.uri150)) || "") }))
        .filter(im => im.uri && !im.uri.includes("spacer.gif"))
    : [];
  const cover =
    (discogsCleanImages[0] && discogsCleanImages[0].uri) ||
    (discogsHit && discogsHit.cover_image && !discogsHit.cover_image.includes("spacer.gif") ? discogsHit.cover_image : "") ||
    (itunes && itunes.cover) ||
    "";
  const backCoverObj = discogsCleanImages.find(im => im.type === "secondary" && im.uri !== cover)
    || discogsCleanImages.find(im => im.uri !== cover)
    || null;
  const backCover = backCoverObj ? backCoverObj.uri : "";

  const storyParagraphs = [];
  if (wiki && Array.isArray(wiki.paragraphs) && wiki.paragraphs.length) {
    storyParagraphs.push(...wiki.paragraphs);
  }
  if (discogsRel && typeof discogsRel.notes === "string" && discogsRel.notes.trim().length > 25) {
    const cleanNotes = discogsRel.notes.replace(/\r\n/g, "\n").trim().slice(0, 650);
    if (!storyParagraphs.length || storyParagraphs.length < 2) {
      storyParagraphs.push(`Pressing & Sleeve Notes (Discogs): ${cleanNotes}`);
    }
  }

  const tracks = Array.isArray(discogsRel?.tracklist)
    ? discogsRel.tracklist.filter(tr => tr.type_ !== "heading").map((tr, i) => ({
        side: tr.position || String(i + 1),
        title: tr.title || "Track",
        length: tr.duration || ""
      }))
    : [];

  const extraPersonnel = Array.isArray(discogsRel?.extraartists)
    ? discogsRel.extraartists.slice(0, 14).map(p => ({
        name: String(p.name || "").replace(/\s*\(\d+\)$/, ""),
        role: p.role || "Credit",
        note: p.tracks ? `Tracks: ${p.tracks}` : "Credited on Discogs release"
      }))
    : [];
  const personnel = [
    { name: reqArtist, role: "Primary Artist", note: "Main release artist" },
    ...extraPersonnel
  ];

  const identifiers = formatDiscogsIdentifiers(discogsRel?.identifiers, 8);

  const avgRating = discogsRel?.community?.rating?.average;
  const score10 = calibrateDiscogsRatingTo10(avgRating);

  const firstSentence = storyParagraphs[0]
    ? (storyParagraphs[0].split(/(?<=[.!?])\s+/)[0] || storyParagraphs[0]).slice(0, 150)
    : `${reqArtist} — ${reqTitle} (${year})`;

  const secondParagraph = storyParagraphs[1] || "";

  return {
    id,
    title: reqTitle,
    artist: reqArtist,
    year,
    label,
    catalogNo,
    genre,
    cover,
    backCover,
    accent: "#f59e0b",
    tagline: firstSentence,
    story: storyParagraphs,
    sessionFacts: [
      { label: "Released", value: (discogsRel && (discogsRel.released_formatted || discogsRel.released)) || year || "Unknown" },
      { label: "Label", value: label || "Vinyl LP" },
      { label: "Origin", value: (discogsRel && discogsRel.country) || "—" },
      { label: "Catalog #", value: catalogNo || "—" }
    ],
    historicalImportance: secondParagraph || (wiki ? `Documented on Wikipedia (${wiki.title}) and cataloged on Discogs.` : `Cataloged on Discogs${relId ? ` as release #${relId}` : ""}.`),
    titleOrigin: `Released by ${reqArtist}${year && year !== "Unknown" ? ` in ${year}` : ""}${label ? ` on ${label}` : ""}.`,
    genreInfluence: genres.length ? `Filed under ${genres.join(", ")}.` : `Filed under ${genre}.`,
    recordingNotes: (discogsRel && discogsRel.notes) ? discogsRel.notes.slice(0, 500) : (wiki ? `Source: Wikipedia (${wiki.title}).` : ""),
    personnel,
    tracks,
    bestPressings: relId ? [{
      name: `${year !== "Unknown" ? year + " " : ""}${label} (${catalogNo})`.trim(),
      note: "Matched Discogs vinyl pressing.",
      discogsUrl: `https://www.discogs.com/release/${relId}`
    }] : [],
    ratings: {
      historic: {
        score: score10,
        note: avgRating ? `Derived from Discogs community rating (${Number(avgRating).toFixed(2)}/5).` : "Open Discogs below for collector ratings."
      },
      audiophile: {
        score: score10,
        note: "Pressing evaluation based on Discogs collector feedback."
      }
    },
    pressing: {
      editionName: `${year !== "Unknown" ? year + " " : ""}${label}`.trim(),
      runoutSample: identifiers.find(x => /matrix|runout/i.test(x)) || catalogNo || "—",
      catalog: catalogNo || "—",
      country: (discogsRel && discogsRel.country) || "—",
      plants: label || "—",
      hallmarks: identifiers.length ? identifiers : ["Check matrix/runout and center label text to confirm pressing."],
      marketRange: discogsRel && discogsRel.lowest_price != null
        ? `From $${Number(discogsRel.lowest_price).toFixed(2)} (${discogsRel.num_for_sale || 0} for sale on Discogs)`
        : "Tap Marketplace below for live pricing",
      versionsCount: masterId ? `Master #${masterId} on Discogs` : (relId ? `Release #${relId} on Discogs` : "Vinyl LP")
    },
    similarAlbums: [],
    discogs: {
      masterUrl: masterId ? `https://www.discogs.com/master/${masterId}` : (relId ? `https://www.discogs.com/release/${relId}` : `https://www.discogs.com/search/?q=${encodeURIComponent(`${reqArtist} ${reqTitle}`)}&type=master`),
      releaseUrl: relId ? `https://www.discogs.com/release/${relId}` : `https://www.discogs.com/search/?q=${encodeURIComponent(`${reqArtist} ${reqTitle}`)}&type=release`,
      marketplaceUrl: relId ? `https://www.discogs.com/sell/release/${relId}?ev=rb` : `https://www.discogs.com/sell/list?q=${encodeURIComponent(`${reqArtist} ${reqTitle}`)}&format=Vinyl`,
      releaseId: relId,
      releaseLabel: relId ? `${label} ${catalogNo} [r${relId}]`.trim() : `${reqArtist} — ${reqTitle}`
    },
    appleMusic: {
      albumId: itunes ? itunes.albumId : null,
      artistId: itunes ? itunes.artistId : null,
      albumUrl: itunes ? itunes.albumUrl : null,
      artistUrl: itunes ? itunes.artistUrl : null
    },
    isDiscogsImport: true,
    storyLoaded: storyParagraphs.length > 0 || tracks.length > 0,
    storyLang: (wiki && wiki.lang) ? wiki.lang : "en",
    storySource: wiki ? "wikipedia+discogs" : "discogs"
  };
}

export function formatDiscogsIdentifiers(rawList, limit = 8) {
  const seen = new Set();
  const out = [];
  for (const idItem of (Array.isArray(rawList) ? rawList : [])) {
    if (!idItem || !idItem.value) continue;
    const val = String(idItem.value).trim();
    const type = String(idItem.type || "Identifier").trim();
    const desc = String(idItem.description || "").trim();
    const label = desc ? `${type} (${desc}): ${val}` : `${type}: ${val}`;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length >= limit) break;
  }
  return out;
}

export function calibrateDiscogsRatingTo10(avgRating) {
  const r = Number(avgRating);
  if (!Number.isFinite(r) || r <= 0) return null;
  const clamped = Math.max(1.0, Math.min(5.0, r));
  // Piecewise curve calibrated for collector bias on Discogs (where average owned LP sits ~4.3-4.6/5)
  const anchors = [
    [1.0, 1.0],
    [2.5, 3.0],
    [3.5, 5.2],
    [4.0, 6.5],
    [4.4, 7.5],
    [4.7, 8.5],
    [4.9, 9.3],
    [5.0, 9.8]
  ];
  for (let i = 0; i < anchors.length - 1; i++) {
    const [x0, y0] = anchors[i];
    const [x1, y1] = anchors[i + 1];
    if (clamped >= x0 && clamped <= x1) {
      const t = (clamped - x0) / (x1 - x0);
      return Math.round((y0 + t * (y1 - y0)) * 10) / 10;
    }
  }
  return 9.8;
}

function dedupeHallmarkLines(arr) {
  const seen = new Set();
  const out = [];
  for (const item of (Array.isArray(arr) ? arr : [])) {
    const s = String(item || "").trim();
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

export async function handleIdentifyRequest(req, options = {}) {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  let body;
  try {
    body = await req.json();
  } catch (e) {
    return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const {
    action = "identify", // 'identify' | 'scan' | 'story' | 'sound' | 'quota'
    imageBase64,
    audioBase64,
    mimeType = "image/jpeg",
    secondaryImageBase64 = "",
    secondaryMimeType = "image/jpeg",
    scanMode = "cover",
    language = "en",
    artist: reqArtist,
    title: reqTitle,
    year: reqYear,
    label: reqLabel,
    catalogNo: reqCatalogNo,
    releaseId: reqReleaseId,
    token,
    oauthToken,
    oauthTokenSecret,
    aiProvider,
    aiApiKey,
    aiModel,
    aiBaseUrl,
    provider,
    apiKey,
    model,
    baseUrl,
    forceRefresh = false
  } = body || {};

  const userProvider = String(aiProvider || provider || "").trim().toLowerCase();
  const userApiKey = String(aiApiKey || apiKey || "").trim();
  const userModel = String(aiModel || model || "").trim();
  const userBaseUrl = String(aiBaseUrl || baseUrl || "").trim();
  const hasUserNonGeminiKey = Boolean(userApiKey && (userProvider === "openai" || userProvider === "anthropic" || userProvider === "custom"));
  const userGeminiKey = (userProvider === "gemini" && userApiKey) ? userApiKey : "";
  const hasUserAiKey = Boolean(userGeminiKey || hasUserNonGeminiKey);

  const monthKey = getQuotaMonthKey();
  const resetDate = getQuotaResetDate();
  const quotaSubject = resolveQuotaSubject(req, body);
  const quotaBlobKey = `quota:${monthKey}:${quotaSubject}`;
  const quotaStore = await openQuotaStore(req.url, options.quotaStore || null);
  const quotaRecord = await readQuotaRecord(quotaStore, quotaBlobKey);
  const proFlag = isProAccount(quotaSubject, body) || quotaRecord.tier === "pro";
  const effectiveTier = hasUserAiKey ? "byok" : (proFlag ? "pro" : "free");
  let currentQuota = buildQuotaPayload({
    tier: effectiveTier,
    used: quotaRecord.used || 0,
    limit: FREE_MONTHLY_AI_SCANS,
    month: monthKey,
    resetDate
  });

  if (action === "quota") {
    return Response.json({ ok: true, quota: currentQuota });
  }

  if (action === "gradeVinyl") {
    if (!imageBase64) {
      return Response.json({ ok: false, error: "Missing vinyl surface photo" }, { status: 400 });
    }
    const serverGeminiKeyG = (process.env.GEMINI_API_KEY || "").trim();
    const geminiKeyG = userGeminiKey || serverGeminiKeyG;
    const consumesG = effectiveTier === "free";
    if (consumesG && currentQuota.remaining <= 0) {
      return Response.json(
        {
          ok: false,
          quotaExceeded: true,
          needsApiKey: true,
          quota: currentQuota,
          error: `You've used all ${FREE_MONTHLY_AI_SCANS} free AI scans this month. Upgrade to Endgroove Pro or add your own free API key for unlimited checks.`
        },
        { status: 402 }
      );
    }
    if (!geminiKeyG && !hasUserNonGeminiKey) {
      return Response.json(
        {
          ok: false,
          needsApiKey: true,
          quota: currentQuota,
          error: "Add an AI Vision key in Settings to run a Visual Surface Check."
        },
        { status: 501 }
      );
    }

    const gradePrompt = `You are Endgroove's vinyl surface visual pre-grader (Goldmine visual inspection only).
Inspect ${secondaryImageBase64 ? "these two angled-light photographs (Side A and Side B)" : "this angled-light photograph"} of a vinyl record surface and center label.
Look specifically for:
- Deep or feelable scratches vs. light paper scuffs / sleeve hairlines
- Groove sheen / luster vs. graying or dulling
- Spindle trails / marks around the center hole
- Label tears, writing, stickers, ring wear, or water damage
- Dust, fingerprints, haze, or residue
- Obvious edge warps

IMPORTANT: You can ONLY perform a visual surface estimate — you cannot hear groove wear, inner-groove distortion, or pressing noise floor. Be conservative and honest.
Return ONLY valid JSON (no markdown fences):
{
  "visualGrade": "M | NM | VG+ | VG | G+ | G | F/P",
  "confidence": "high | medium | low",
  "summary": "1-2 concise sentences summarizing visible surface condition",
  "findings": ["short specific observation 1", "short specific observation 2"],
  "playGradeNote": "Visual pre-grade only — true Goldmine grading requires play-grading for groove wear and surface noise."
}`;

    const gradeParts = [{ text: gradePrompt }];
    gradeParts.push({ inlineData: { mimeType: mimeType || "image/jpeg", data: imageBase64 } });
    if (secondaryImageBase64) {
      gradeParts.push({ inlineData: { mimeType: secondaryMimeType || "image/jpeg", data: secondaryImageBase64 } });
    }

    let gradeRes = { ok: false, error: "No vision provider available." };
    let usedModel = "";
    if (hasUserNonGeminiKey) {
      gradeRes = await callUserProviderJson({
        provider: userProvider,
        apiKey: userApiKey,
        model: userModel,
        baseUrl: userBaseUrl,
        prompt: gradePrompt,
        imageBase64,
        mimeType: mimeType || "image/jpeg",
        secondaryImageBase64,
        secondaryMimeType: secondaryMimeType || "image/jpeg",
        storyMode: false
      });
      if (gradeRes.ok) usedModel = `${userProvider}:${gradeRes.model}`;
    } else {
      gradeRes = await callGeminiWithFallback({
        geminiKey: geminiKeyG,
        parts: gradeParts,
        isVision: true,
        fastMode: true,
        storyMode: false,
        preferredModel: userGeminiKey ? userModel : ""
      });
      if (gradeRes.ok) usedModel = `gemini:${gradeRes.model}`;
    }

    if (!gradeRes.ok || !gradeRes.info) {
      return Response.json({ ok: false, error: gradeRes.error || "Could not analyze vinyl surface. Try a clearer angled-light photo." }, { status: 502 });
    }
    const parsed = gradeRes.info;

    const allowedGrades = new Set(["M", "NM", "VG+", "VG", "G+", "G", "F/P"]);
    const visualGradeRaw = String(parsed.visualGrade || "").trim().toUpperCase();
    const visualGrade = allowedGrades.has(visualGradeRaw) ? visualGradeRaw : "VG+";
    const confidenceRaw = String(parsed.confidence || "medium").trim().toLowerCase();
    const confidence = ["high", "medium", "low"].includes(confidenceRaw) ? confidenceRaw : "medium";
    const findings = Array.isArray(parsed.findings) ? parsed.findings.map(x => String(x || "").trim()).filter(Boolean).slice(0, 6) : [];
    const summary = String(parsed.summary || "").trim() || "Visual surface inspection completed.";
    const playGradeNote = String(parsed.playGradeNote || "").trim() || "Visual pre-grade only — true Goldmine grading requires play-grading for groove wear and surface noise.";

    if (consumesG) {
      const nextUsed = (Number(quotaRecord.used) || 0) + 1;
      await writeQuotaRecord(quotaStore, quotaBlobKey, { ...quotaRecord, used: nextUsed, updatedAt: Date.now() });
      currentQuota = buildQuotaPayload({
        tier: effectiveTier,
        used: nextUsed,
        limit: FREE_MONTHLY_AI_SCANS,
        month: monthKey,
        resetDate
      });
    }

    return Response.json({
      ok: true,
      model: usedModel,
      quota: currentQuota,
      grade: {
        visualGrade,
        confidence,
        summary,
        findings,
        playGradeNote,
        checkedAt: Date.now()
      }
    });
  }

  if (action === "scanPriceSticker") {
    if (!imageBase64) {
      return Response.json({ ok: false, error: "Missing price sticker photo" }, { status: 400 });
    }
    const serverGeminiKeyS = (process.env.GEMINI_API_KEY || "").trim();
    const geminiKeyS = userGeminiKey || serverGeminiKeyS;
    if (!geminiKeyS && !hasUserNonGeminiKey) {
      return Response.json(
        { ok: false, needsApiKey: true, error: "Add an AI Vision key in Settings to scan price stickers." },
        { status: 501 }
      );
    }

    const stickerPrompt = `You are Endgroove's record store price sticker reader.
Inspect this photo of a vinyl record sleeve or price sticker and extract the price, currency, condition grade (if printed, e.g. NM, VG+, VG, G+, Sealed), and record store name (if printed on the sticker).
Return ONLY valid JSON with these exact keys:
{
  "price": 24.99,
  "currency": "USD",
  "condition": "VG+",
  "storeName": "",
  "rawText": "text read from sticker"
}
If no price is visible, set "price": null.`;

    let stickerRes = { ok: false, info: null, error: "" };
    let usedModelS = "";
    if (hasUserNonGeminiKey) {
      stickerRes = await callOpenAICompatibleVision({
        provider: userProvider,
        apiKey: userApiKey,
        model: userModel,
        prompt: stickerPrompt,
        imageBase64,
        mimeType
      });
      if (stickerRes.ok) usedModelS = `${userProvider}:${stickerRes.model}`;
    } else {
      stickerRes = await callGeminiVision({
        apiKey: geminiKeyS,
        prompt: stickerPrompt,
        imageBase64,
        mimeType,
        fastMode: true,
        storyMode: false,
        preferredModel: userGeminiKey ? userModel : ""
      });
      if (stickerRes.ok) usedModelS = `gemini:${stickerRes.model}`;
    }

    if (!stickerRes.ok || !stickerRes.info) {
      return Response.json({ ok: false, error: stickerRes.error || "Could not read price sticker. Try a closer photo." }, { status: 502 });
    }
    const info = stickerRes.info;
    const rawPrice = info.price != null ? parseFloat(String(info.price).replace(/[^0-9.]/g, "")) : NaN;
    const price = Number.isFinite(rawPrice) && rawPrice > 0 ? Math.round(rawPrice * 100) / 100 : null;
    const currency = String(info.currency || "USD").trim().toUpperCase().slice(0, 6) || "USD";
    const condRaw = String(info.condition || "").trim();
    const storeName = String(info.storeName || "").trim().slice(0, 80);
    const rawText = String(info.rawText || "").trim().slice(0, 200);

    return Response.json({
      ok: true,
      model: usedModelS,
      sticker: { price, currency, condition: condRaw, storeName, rawText }
    });
  }

  const isStoryOnly = action === "story";
  const isSoundScan = action === "sound";
  if (!isStoryOnly && !isSoundScan && !imageBase64) {
    return Response.json({ ok: false, error: "Missing photo data" }, { status: 400 });
  }
  if (isSoundScan && !audioBase64) {
    return Response.json({ ok: false, error: "Missing audio clip data" }, { status: 400 });
  }
  if (isStoryOnly && (!reqArtist || !reqTitle)) {
    return Response.json({ ok: false, error: "Missing artist or title" }, { status: 400 });
  }

  const bypassCache = Boolean(forceRefresh);
  const storyCacheKey = isStoryOnly
    ? `story:v1:${language}:${reqReleaseId ? `r-${String(reqReleaseId).trim()}` : hashCacheKey(normalizeCacheToken(reqArtist), normalizeCacheToken(reqTitle), normalizeCacheToken(reqYear))}`
    : "";
  const visionCacheKey = (!isStoryOnly && !isSoundScan && typeof imageBase64 === "string" && imageBase64.length >= 256)
    ? `vision:v1:${hashCacheKey(scanMode, language, imageBase64, secondaryImageBase64 || "")}`
    : "";
  const activeCacheKey = storyCacheKey || visionCacheKey;
  const activeCacheTtl = isStoryOnly ? CACHE_TTL_MS.STORY : CACHE_TTL_MS.VISION;
  const cacheStore = activeCacheKey ? await openSharedCacheStore(req.url, options.cacheStore || null, options.storeFactory || null) : null;

  if (activeCacheKey && !bypassCache) {
    const cached = await readCacheEntry(cacheStore, activeCacheKey, {
      forceRefresh: false,
      useMemoryL1: !options.cacheStore && !options.quotaStore
    });
    if (cached.hit && cached.value && cached.value.ok && cached.value.album) {
      return Response.json({
        ...cached.value,
        cached: true,
        cachedAt: cached.cachedAt,
        quota: currentQuota
      });
    }
  }

  // Free Tier: enforce 15 monthly AI scans on both Web and iOS when using server GEMINI_API_KEY
  const consumesAiQuota = !isStoryOnly && effectiveTier === "free";
  if (consumesAiQuota && currentQuota.remaining <= 0) {
    return Response.json(
      {
        ok: false,
        quotaExceeded: true,
        needsApiKey: true,
        quota: currentQuota,
        error: `You've used all ${FREE_MONTHLY_AI_SCANS} free AI scans this month. Upgrade to Endgroove Pro or add your own free API key for unlimited scans.`
      },
      { status: 402 }
    );
  }

  const serverGeminiKey = (process.env.GEMINI_API_KEY || "").trim();
  const geminiKey = userGeminiKey || serverGeminiKey;
  const auddToken = (process.env.AUDD_API_TOKEN || "").trim();
  const authOpts = { token, oauthToken, oauthTokenSecret };

  // Photo scanning requires Gemini or a user AI vision key; sound scanning uses AudD and/or Gemini Audio; story mode falls back to Wikipedia + Discogs
  if (!geminiKey && !isStoryOnly && !(isSoundScan && auddToken) && !(hasUserNonGeminiKey && !isSoundScan)) {
    return Response.json(
      {
        ok: false,
        needsApiKey: true,
        quota: currentQuota,
        error: "GEMINI_API_KEY is not configured in Netlify Environment Variables."
      },
      { status: 501 }
    );
  }

  const schemaSpec = `Return ONLY valid JSON with this exact schema (no markdown fences):
{
  "artist": "string",
  "title": "string",
  "year": "YYYY",
  "label": "string",
  "catalogNo": "string",
  "genre": "string",
  "tagline": "1 crisp sentence",
  "story": ["Paragraph 1 on how the album came together", "Paragraph 2 on recording sessions and atmosphere"],
  "sessionFacts": [{"label": "Recorded", "value": "string"}, {"label": "Studio", "value": "string"}, {"label": "Producer", "value": "string"}, {"label": "Format", "value": "Vinyl LP"}],
  "historicalImportance": "1-2 sentences",
  "titleOrigin": "1-2 sentences",
  "genreInfluence": "1-2 sentences",
  "recordingNotes": "1-2 sentences on studio, gear, producer, engineers",
  "personnel": [{"name": "string", "role": "string", "note": "string"}],
  "tracks": [{"side": "A1", "title": "string", "length": "0:00"}],
  "bestPressings": [{"name": "string", "note": "string"}],
  "ratings": {
    "historic": {"score": 6.8, "note": "string"},
    "audiophile": {"score": 6.5, "note": "string"}
  },
  "pressing": {
    "editionName": "string",
    "runoutSample": "string",
    "plants": "string",
    "country": "string",
    "hallmarks": ["hallmark 1", "hallmark 2"],
    "marketRange": "string",
    "versionsCount": "Vinyl LP"
  },
  "similarAlbums": [{"artist": "string", "title": "string", "year": "YYYY", "reason": "string"}]
}`;

  const fastScanSchemaSpec = `Return ONLY compact valid JSON (no markdown fences):
{
  "artist": "string",
  "title": "string",
  "trackTitle": "string (only for audio/sound recognition, else empty)",
  "sideDetected": "front | back | label | barcode",
  "barcodeDetected": "digits only if visible, else empty",
  "confidence": "high | medium | low",
  "candidates": [{"artist": "string", "title": "string", "year": "YYYY", "label": "string", "catalogNo": "string", "reason": "short note"}],
  "year": "YYYY",
  "label": "string",
  "catalogNo": "string",
  "genre": "string",
  "tagline": "1 crisp sentence",
  "story": ["1 concise paragraph on the album and sessions"],
  "ratings": {
    "historic": {"score": 6.8, "note": "short note"},
    "audiophile": {"score": 6.5, "note": "short note"}
  },
  "pressing": {
    "editionName": "string",
    "runoutSample": "string",
    "plants": "string",
    "country": "string",
    "hallmarks": ["hallmark 1", "hallmark 2"],
    "marketRange": "string",
    "versionsCount": "Vinyl LP"
  },
  "bestPressings": [{"name": "string", "note": "short note"}]
}`;

  const prompt = isStoryOnly
    ? `You are Endgroove, an expert vinyl record archivist and discographer.
Write the rich vinyl liner-notes story, recording craft, pressing guide, ratings, and recommendations for:
Artist: "${reqArtist}"
Album: "${reqTitle}"
Year: "${reqYear || ""}"
Label: "${reqLabel || ""}"
Catalog #: "${reqCatalogNo || ""}"
Be concise and vivid: keep story paragraphs 2-3 sentences each, up to 6 key personnel, up to 4 similar albums, and omit filler.
Write all descriptive prose fields in the user's language: "${describeLanguage(language)}".
Keep artist name, album title, track titles, and catalog numbers in their canonical original form.
RATING CALIBRATION (do NOT inflate scores above 9.0):
- historic.score (1.0-10.0): 3.0-4.9 niche/minor release; 5.0-6.4 solid catalog album; 6.5-7.9 notable genre standout; 8.0-8.9 major influential classic; 9.0-9.5 landmark masterpiece; 9.6-10.0 once-in-a-generation cultural milestone (e.g. Kind of Blue, Dark Side of the Moon). Most albums belong between 5.5 and 8.2.
- audiophile.score (1.0-10.0): reflect actual pressing/mastering reputation, not just musical quality. Most standard pressings belong between 5.5 and 8.0.
${schemaSpec}`
    : (isSoundScan
      ? `You are Endgroove, an expert music & vinyl recognition engine (like Shazam).
Listen carefully to this short audio recording of music playing nearby.
Identify the exact song ("trackTitle"), artist ("artist"), and parent vinyl album ("title") ONLY if you genuinely recognize the song from its lyrics, melody, vocals, or instrumentation.
CRITICAL: If the audio is silence, noise, speech without recognizable music, or you cannot confidently identify the exact track and artist, DO NOT guess and DO NOT substitute a famous classic album. Return ONLY: {"notFound": true, "reason": "brief explanation"}.
Write descriptive fields in language "${describeLanguage(language)}". Keep artist, album, and track titles canonical.
${fastScanSchemaSpec}`
      : `You are Endgroove, an expert vinyl record archivist and discographer.
Analyze ${secondaryImageBase64 ? "these two photographs (front + back/label/barcode)" : "this photograph"} of a vinyl record (${scanMode === "pressing" ? "center label or deadwax/runout matrix" : (scanMode === "barcode" ? "printed UPC/EAN barcode and nearby sleeve markings" : "album sleeve — either FRONT cover artwork or BACK cover with tracklist, credits, catalog number, label logos, and barcode")}).
Be thorough: inspect ALL visible clues including cover artwork, spine/corner catalog numbers, record label logos, tracklists on back covers, copyright/phonographic (℗/©) lines, matrix/runout etchings, and UPC/EAN barcodes. Back covers with tracklists and catalog numbers are often MORE reliable than front covers for identifying the exact pressing.
Identify the exact album and pressing details ONLY if you can genuinely recognize the release from the photo(s).
If confidence is "medium" (e.g., partial glare, multiple similar pressings, or partially obscured text), still provide your best match AND populate "candidates" with up to 3 plausible releases so the user can confirm without retaking.
CRITICAL: If the photo is completely blurry, dark, obstructed, does not show a vinyl record/sleeve/label/barcode, or you have zero reliable clues, DO NOT guess and DO NOT substitute a famous classic album. Instead return ONLY: {"notFound": true, "reason": "brief explanation"}.
Be concise and fast. Write descriptive fields in language "${describeLanguage(language)}".
Keep artist name, album title, and catalog numbers in their canonical original form.
RATING CALIBRATION (do NOT inflate scores above 9.0):
- historic.score (1.0-10.0): 3.0-4.9 niche/minor release; 5.0-6.4 solid catalog album; 6.5-7.9 notable genre standout; 8.0-8.9 major influential classic; 9.0-9.5 landmark masterpiece; 9.6-10.0 once-in-a-generation cultural milestone (e.g. Kind of Blue, Dark Side of the Moon). Most albums belong between 5.5 and 8.2.
- audiophile.score (1.0-10.0): reflect actual pressing/mastering reputation, not just musical quality. Most standard pressings belong between 5.5 and 8.0.
${fastScanSchemaSpec}`);

  const parts = [{ text: prompt }];
  if (isSoundScan) {
    const rawAudioMime = (String(mimeType || "audio/webm").split(";")[0].trim().toLowerCase()) || "audio/webm";
    const audioMimeMap = {
      "audio/m4a": "audio/mp4",
      "audio/x-m4a": "audio/mp4",
      "audio/x-wav": "audio/wav",
      "audio/wave": "audio/wav",
      "audio/mp3": "audio/mpeg"
    };
    const cleanAudioMime = audioMimeMap[rawAudioMime] || rawAudioMime;
    parts.push({ inline_data: { mime_type: cleanAudioMime, data: audioBase64 } });
  } else if (!isStoryOnly) {
    parts.push({ inline_data: { mime_type: mimeType, data: imageBase64 } });
    if (secondaryImageBase64) {
      parts.push({ inline_data: { mime_type: secondaryMimeType || "image/jpeg", data: secondaryImageBase64 } });
    }
  }

  try {
    let gemResult = { ok: false, error: "GEMINI_API_KEY is not configured in Netlify Environment Variables.", status: 501 };
    let recognitionSource = "";
    let recognizedTrack = "";
    let itunesPromise = null;
    let discogsSearchPromise = null;

    if (isStoryOnly) {
      itunesPromise = fetchItunesEnrichment(reqArtist, reqTitle, 4000);
      if (!reqReleaseId) {
        discogsSearchPromise = fetchDiscogsSearchHit(reqArtist, reqTitle, authOpts, 4000);
      }
    }

    if (isSoundScan && auddToken) {
      const auddHit = await recognizeAudioWithAudD(audioBase64);
      if (auddHit) {
        recognizedTrack = auddHit.trackTitle || "";
        recognitionSource = "audd";
        gemResult = {
          ok: true,
          model: "audd-fingerprint",
          info: {
            artist: auddHit.artist,
            title: auddHit.title,
            trackTitle: auddHit.trackTitle,
            year: auddHit.year,
            label: auddHit.label,
            genre: "Vinyl",
            tagline: auddHit.trackTitle ? `Recognized "${auddHit.trackTitle}" by ${auddHit.artist}` : `${auddHit.artist} — ${auddHit.title}`,
            story: []
          }
        };
      }
    }

    if (!gemResult.ok && hasUserNonGeminiKey && !isSoundScan) {
      gemResult = await callUserProviderJson({
        provider: userProvider,
        apiKey: userApiKey,
        model: userModel,
        baseUrl: userBaseUrl,
        prompt,
        imageBase64: isStoryOnly ? "" : imageBase64,
        mimeType,
        secondaryImageBase64: isStoryOnly ? "" : secondaryImageBase64,
        secondaryMimeType,
        storyMode: isStoryOnly
      });
      if (gemResult.ok) {
        recognitionSource = `${userProvider}:${gemResult.model}`;
      }
    }

    if (!gemResult.ok && geminiKey) {
      gemResult = await callGeminiWithFallback({
        geminiKey,
        parts,
        isVision: !isStoryOnly,
        fastMode: !isStoryOnly,
        storyMode: isStoryOnly,
        preferredModel: userGeminiKey ? userModel : ""
      });
      if (!gemResult.ok && userGeminiKey && serverGeminiKey && serverGeminiKey !== userGeminiKey) {
        gemResult = await callGeminiWithFallback({
          geminiKey: serverGeminiKey,
          parts,
          isVision: !isStoryOnly,
          fastMode: !isStoryOnly,
          storyMode: isStoryOnly
        });
      }
      if (gemResult.ok) {
        recognitionSource = isSoundScan ? `gemini-audio:${gemResult.model}` : `gemini:${gemResult.model}`;
        if (gemResult.info && gemResult.info.trackTitle) {
          recognizedTrack = String(gemResult.info.trackTitle).trim();
        }
      }
    }

    if (!gemResult.ok) {
      if (isStoryOnly) {
        // Graceful live fallback: Wikipedia + Discogs release notes so "Load Full Story" works even without Gemini
        const [wiki, discogsRel, discogsHit, itunes] = await Promise.all([
          fetchWikipediaAlbumStory(reqArtist, reqTitle, language),
          fetchDiscogsReleaseFallback(reqReleaseId, authOpts),
          discogsSearchPromise || Promise.resolve(null),
          itunesPromise || Promise.resolve(null)
        ]);

        const fallbackAlbum = buildFallbackStoryAlbum({
          reqArtist,
          reqTitle,
          reqYear,
          reqLabel,
          reqCatalogNo,
          reqReleaseId,
          language,
          wiki,
          discogsRel,
          discogsHit,
          itunes
        });

        const notice = !geminiKey
          ? "Loaded liner story from Wikipedia & Discogs (add GEMINI_API_KEY in Netlify for AI deep-dive notes)."
          : `Loaded liner story from Wikipedia & Discogs (Gemini fallback: ${gemResult.error}).`;

        if (fallbackAlbum.story.length > 0 || fallbackAlbum.tracks.length > 0) {
          return Response.json({
            ok: true,
            storySource: fallbackAlbum.storySource,
            notice,
            needsApiKey: !geminiKey,
            album: fallbackAlbum
          });
        }
      }

      return Response.json(
        {
          ok: false,
          needsApiKey: !geminiKey,
          error: gemResult.error || "Story generation failed"
        },
        { status: !geminiKey ? 501 : (gemResult.status === 504 ? 504 : 502) }
      );
    }

    const info = gemResult.info;
    const isUnknownPlaceholder = (val) => {
      const s = String(val || "").trim();
      return !s || /^(unknown|unknown artist|untitled|n\/a|none|unidentified|not found)$/i.test(s);
    };
    const finalArtist = (info && info.artist) || reqArtist;
    const finalTitle = (info && info.title) || reqTitle;
    if ((info && info.notFound) || isUnknownPlaceholder(finalTitle) || isUnknownPlaceholder(finalArtist)) {
      return Response.json(
        {
          ok: false,
          notFound: true,
          error: (info && info.reason) || "Album not found — could not recognize a vinyl record in this photo."
        },
        { status: 422 }
      );
    }

    const [discogsHit, itunes] = await Promise.all([
      discogsSearchPromise || (!reqReleaseId ? fetchDiscogsSearchHit(finalArtist, finalTitle, authOpts) : Promise.resolve(null)),
      itunesPromise || fetchItunesEnrichment(finalArtist, finalTitle)
    ]);

    const relId = reqReleaseId ? String(reqReleaseId) : (discogsHit && discogsHit.id ? String(discogsHit.id) : "");
    const masterId = discogsHit && discogsHit.master_id ? String(discogsHit.master_id) : "";
    const id = relId ? `discogs-${relId}` : `scan-${Date.now()}`;
    const cover = (discogsHit && discogsHit.cover_image && !discogsHit.cover_image.includes("spacer.gif"))
      ? discogsHit.cover_image
      : ((itunes && itunes.cover) || "");

    const storyArr = Array.isArray(info.story)
      ? info.story.filter(Boolean)
      : (typeof info.story === "string" && info.story.trim() ? [info.story.trim()] : []);

    const hallmarksArr = dedupeHallmarkLines(
      info.pressing && Array.isArray(info.pressing.hallmarks)
        ? info.pressing.hallmarks
        : (info.pressing && typeof info.pressing.hallmarks === "string" ? [info.pressing.hallmarks] : ["Check matrix/runout and label text to confirm pressing."])
    );

    const album = {
      id,
      title: finalTitle,
      artist: finalArtist,
      year: String(info.year || reqYear || (discogsHit && discogsHit.year) || "Unknown"),
      label: info.label || reqLabel || (discogsHit && Array.isArray(discogsHit.label) ? discogsHit.label[0] : "Vinyl LP"),
      catalogNo: info.catalogNo || reqCatalogNo || (discogsHit && discogsHit.catno) || (relId ? `r${relId}` : "LP"),
      genre: info.genre || "Vinyl",
      cover,
      accent: "#f59e0b",
      tagline: info.tagline || `${finalArtist} (${info.year || reqYear || ""})`,
      story: storyArr,
      sessionFacts: Array.isArray(info.sessionFacts) && info.sessionFacts.length
        ? info.sessionFacts
        : [
            { label: "Released", value: String(info.year || reqYear || "Unknown") },
            { label: "Label", value: info.label || reqLabel || "Vinyl LP" },
            { label: "Catalog #", value: info.catalogNo || reqCatalogNo || "—" },
            { label: "Genre", value: info.genre || "Vinyl" }
          ],
      historicalImportance: info.historicalImportance || "",
      titleOrigin: info.titleOrigin || "",
      genreInfluence: info.genreInfluence || "",
      recordingNotes: info.recordingNotes || "",
      personnel: Array.isArray(info.personnel) && info.personnel.length ? info.personnel : [{ name: finalArtist, role: "Artist", note: "Primary credit" }],
      tracks: Array.isArray(info.tracks) ? info.tracks.map((tr, i) => ({
        side: tr.side || String(i + 1),
        title: tr.title || "Track",
        length: tr.length || tr.duration || ""
      })) : [],
      bestPressings: (Array.isArray(info.bestPressings) ? info.bestPressings : []).map(bp => ({
        name: bp.name || "Original Pressing",
        note: bp.note || "",
        discogsUrl: relId ? `https://www.discogs.com/release/${relId}` : `https://www.discogs.com/search/?q=${encodeURIComponent(`${finalArtist} ${finalTitle} ${bp.name || ""}`)}&type=release`
      })),
      ratings: {
        historic: { score: parseScore(info.ratings && info.ratings.historic && info.ratings.historic.score), note: (info.ratings && info.ratings.historic && info.ratings.historic.note) || "" },
        audiophile: { score: parseScore(info.ratings && info.ratings.audiophile && info.ratings.audiophile.score), note: (info.ratings && info.ratings.audiophile && info.ratings.audiophile.note) || "" }
      },
      pressing: {
        editionName: (info.pressing && info.pressing.editionName) || `${info.year || reqYear || ""} ${info.label || reqLabel || "Vinyl LP"}`.trim(),
        runoutSample: (info.pressing && (info.pressing.runoutSample || info.pressing.runoutMatrix)) || info.catalogNo || reqCatalogNo || "—",
        catalog: info.catalogNo || reqCatalogNo || "—",
        country: (info.pressing && info.pressing.country) || "—",
        plants: (info.pressing && info.pressing.plants) || info.label || reqLabel || "—",
        hallmarks: hallmarksArr,
        marketRange: (info.pressing && info.pressing.marketRange) || "Tap Marketplace below for live pricing",
        versionsCount: (info.pressing && info.pressing.versionsCount) || (relId ? `Release #${relId} on Discogs` : "Vinyl LP")
      },
      similarAlbums: Array.isArray(info.similarAlbums) ? info.similarAlbums : [],
      discogs: {
        masterUrl: masterId ? `https://www.discogs.com/master/${masterId}` : (relId ? `https://www.discogs.com/release/${relId}` : `https://www.discogs.com/search/?q=${encodeURIComponent(`${finalArtist} ${finalTitle}`)}&type=master`),
        releaseUrl: relId ? `https://www.discogs.com/release/${relId}` : `https://www.discogs.com/search/?q=${encodeURIComponent(`${finalArtist} ${finalTitle}`)}&type=release`,
        marketplaceUrl: relId ? `https://www.discogs.com/sell/release/${relId}?ev=rb` : `https://www.discogs.com/sell/list?q=${encodeURIComponent(`${finalArtist} ${finalTitle}`)}&format=Vinyl`,
        releaseId: relId,
        releaseLabel: relId ? `${info.label || reqLabel || "Discogs"} ${info.catalogNo || reqCatalogNo || ""} [r${relId}]`.trim() : `${finalArtist} — ${finalTitle}`
      },
      appleMusic: {
        albumId: itunes ? itunes.albumId : null,
        artistId: itunes ? itunes.artistId : null,
        albumUrl: itunes ? itunes.albumUrl : null,
        artistUrl: itunes ? itunes.artistUrl : null
      },
      isDiscogsImport: true,
      storyLoaded: Boolean(isStoryOnly || storyArr.length >= 2),
      storyLang: language,
      storySource: recognitionSource || `gemini:${gemResult.model}`
    };

    const rawCandidates = Array.isArray(info.candidates) ? info.candidates : [];
    const candidates = rawCandidates
      .filter((c) => c && c.artist && c.title)
      .slice(0, 3)
      .map((c) => ({
        artist: String(c.artist).trim(),
        title: String(c.title).trim(),
        year: String(c.year || "").trim(),
        label: String(c.label || "").trim(),
        catalogNo: String(c.catalogNo || "").trim(),
        reason: String(c.reason || "").trim()
      }));

    if (consumesAiQuota) {
      const nextUsed = (Number(quotaRecord.used) || 0) + 1;
      await writeQuotaRecord(quotaStore, quotaBlobKey, {
        ...quotaRecord,
        used: nextUsed,
        updatedAt: Date.now()
      });
      currentQuota = buildQuotaPayload({
        tier: effectiveTier,
        used: nextUsed,
        limit: FREE_MONTHLY_AI_SCANS,
        month: monthKey,
        resetDate
      });
    }

    const responsePayload = {
      ok: true,
      cached: false,
      storySource: recognitionSource || `gemini:${gemResult.model}`,
      recognitionSource: recognitionSource || `gemini:${gemResult.model}`,
      recognizedTrack: recognizedTrack || "",
      sideDetected: String(info.sideDetected || "").trim().toLowerCase() || (scanMode === "pressing" ? "label" : (scanMode === "barcode" ? "barcode" : "front")),
      barcodeDetected: String(info.barcodeDetected || "").replace(/[^0-9]/g, ""),
      confidence: String(info.confidence || "high").trim().toLowerCase(),
      candidates,
      quota: currentQuota,
      model: gemResult.model,
      album
    };
    if (activeCacheKey) {
      const { quota: _ignoredQuota, ...cacheablePayload } = responsePayload;
      await writeCacheEntry(cacheStore, activeCacheKey, cacheablePayload, {
        ttlMs: activeCacheTtl,
        useMemoryL1: !options.cacheStore && !options.quotaStore
      });
    }
    return Response.json(responsePayload);
  } catch (err) {
    return Response.json({ ok: false, error: err.message || "Story generation failed" }, { status: 500 });
  }
}

export default async (req) => handleIdentifyRequest(req);
