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

const USER_AGENT = "EndgrooveApp/1.0 (+https://endgroove.netlify.app)";
const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function buildDiscogsAuthHeader({ token, oauthToken, oauthTokenSecret } = {}) {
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

function formatMoney(value, currency = "USD") {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return "";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(num);
  } catch {
    return `$${num.toFixed(2)}`;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isReasonableVinylPrice(num) {
  return Number.isFinite(num) && num >= 4 && num <= 2500;
}

function cleanRetailerQuery(artist, title) {
  const cleanTitle = String(title || "").trim();
  const rawArtist = String(artist || "").trim();
  const isGenericArtist = /^(various|various artists|v\/a|va|unknown|unknown artist|soundtrack|ost)$/i.test(rawArtist);
  if (cleanTitle && isGenericArtist) return cleanTitle;
  return [rawArtist, cleanTitle].filter(Boolean).join(" ").trim();
}

const RETAILER_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "into", "over", "under", "that", "this",
  "vinyl", "lp", "2lp", "3lp", "edition", "deluxe", "remastered", "reissue",
  "import", "colored", "colour", "color", "album", "record", "disc", "vol",
  "volume", "limited", "exclusive", "pre", "order", "new", "sealed", "music"
]);

function normalizeMatchText(raw) {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function extractDistinctiveTokens(raw) {
  return normalizeMatchText(raw)
    .split(/\s+/)
    .filter(w => w.length >= 3 && !RETAILER_STOP_WORDS.has(w));
}

function slugifySegment(raw) {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function matchesRetailerProduct(productText, { artist = "", title = "" } = {}) {
  const textNorm = normalizeMatchText(productText);
  if (!textNorm) return false;
  const titleNorm = normalizeMatchText(title);
  const rawArtist = String(artist || "").trim();
  const isGenericArtist = !rawArtist || /^(various|various artists|v\/a|va|unknown|unknown artist|soundtrack|ost)$/i.test(rawArtist);
  const artistTokens = isGenericArtist ? [] : extractDistinctiveTokens(rawArtist);
  const titleTokens = extractDistinctiveTokens(title);
  const textWords = new Set(textNorm.split(/\s+/));

  const artistHit = artistTokens.length === 0 || artistTokens.some(t => textWords.has(t) || textNorm.includes(t));

  if (titleNorm.length >= 4 && textNorm.includes(titleNorm)) {
    // For single-word titles with a known artist, also require an artist hit
    if (titleTokens.length <= 1 && artistTokens.length > 0) return artistHit;
    return true;
  }

  if (titleTokens.length === 0) {
    return artistTokens.length > 0 && artistHit;
  }

  const matchedTitleTokens = titleTokens.filter(t => textWords.has(t) || textNorm.includes(t));
  const minRequired = titleTokens.length === 1 ? 1 : Math.max(2, Math.ceil(titleTokens.length * 0.65));
  if (matchedTitleTokens.length < minRequired) return false;

  // When a non-generic artist is specified and title is short (<3 distinctive tokens), require artist match too
  if (artistTokens.length > 0 && titleTokens.length < 3 && !artistHit) return false;
  return true;
}

function parseDateToIso(raw) {
  const s = String(raw || "").replace(/^Sold\s+/i, "").trim();
  if (!s) return "";
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const d = new Date(s);
  if (!Number.isNaN(d.getTime()) && d.getUTCFullYear() >= 2000 && d.getUTCFullYear() <= 2035) {
    return d.toISOString().slice(0, 10);
  }
  return "";
}

function computeMedian(nums) {
  const valid = (nums || []).filter(n => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!valid.length) return null;
  const mid = Math.floor(valid.length / 2);
  const med = valid.length % 2 === 1 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
  return Math.round(med * 100) / 100;
}

export function parseDiscogsSalesHistoryHtml(html) {
  if (!html || typeof html !== "string") return null;
  const result = { lastSoldDate: "", lowest: null, median: null, highest: null, sales: [] };

  const extractLabeledMoney = (labelRe) => {
    const m = html.match(new RegExp(labelRe + "[\\s\\S]{0,180}?\\$([0-9,]+(?:\\.[0-9]{2})?)", "i"));
    if (!m) return null;
    const num = Number(String(m[1]).replace(/,/g, ""));
    return isReasonableVinylPrice(num) ? Math.round(num * 100) / 100 : null;
  };
  result.lowest = extractLabeledMoney("(?:Lowest|Low)");
  result.median = extractLabeledMoney("Median");
  result.highest = extractLabeledMoney("(?:Highest|High)");

  const lastSoldMatch = html.match(/Last\s+Sold[\s\S]{0,140}?((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2})/i);
  if (lastSoldMatch && lastSoldMatch[1]) {
    result.lastSoldDate = parseDateToIso(lastSoldMatch[1]);
  }

  // Extract individual dated sales from embedded JSON or table rows
  const seen = new Set();
  const pushSale = (dateRaw, priceRaw, condition = "") => {
    const date = parseDateToIso(dateRaw);
    const price = Number(String(priceRaw || "").replace(/,/g, ""));
    if (!date || !isReasonableVinylPrice(price)) return;
    const rounded = Math.round(price * 100) / 100;
    const key = `${date}|${rounded}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.sales.push({
      date,
      price: rounded,
      formatted: formatMoney(rounded, "USD"),
      condition: String(condition || "").trim(),
      source: "discogs"
    });
  };

  // Pattern A: table rows with date + $price
  const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rm;
  while ((rm = rowRe.exec(html)) !== null) {
    const row = rm[1];
    const dm = row.match(/(\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4})/i);
    const pm = row.match(/\$([0-9,]+\.[0-9]{2})/);
    if (dm && pm) {
      const condMatch = row.match(/\b(Mint \(M\)|Near Mint \(NM or M-\)|Very Good Plus \(VG\+\)|Very Good \(VG\)|NM|VG\+|VG)\b/i);
      pushSale(dm[1], pm[1], condMatch ? condMatch[1] : "");
    }
    if (result.sales.length >= 30) break;
  }

  // Pattern B: JSON sales arrays (e.g. {"date":"2026-10-01","price":32.5})
  const jsonSaleRe = /"(?:date|sold_at|soldDate)"\s*:\s*"([^"]+)"[^}]{0,180}?"(?:price|value|amount)"\s*:\s*"?([0-9]+(?:\.[0-9]{1,2})?)"?/gi;
  let jsm;
  while ((jsm = jsonSaleRe.exec(html)) !== null) {
    pushSale(jsm[1], jsm[2], "");
    if (result.sales.length >= 30) break;
  }

  result.sales.sort((a, b) => a.date.localeCompare(b.date));
  if (result.sales.length && !result.lastSoldDate) {
    result.lastSoldDate = result.sales[result.sales.length - 1].date;
  }
  if (result.sales.length) {
    const prices = result.sales.map(s => s.price);
    if (!result.lowest) result.lowest = Math.min(...prices);
    if (!result.highest) result.highest = Math.max(...prices);
    if (!result.median) result.median = computeMedian(prices);
  }

  if (!result.lowest && !result.median && !result.highest && !result.sales.length) return null;
  return {
    lastSoldDate: result.lastSoldDate,
    lowest: result.lowest,
    lowestFormatted: result.lowest ? formatMoney(result.lowest, "USD") : "",
    median: result.median,
    medianFormatted: result.median ? formatMoney(result.median, "USD") : "",
    highest: result.highest,
    highestFormatted: result.highest ? formatMoney(result.highest, "USD") : "",
    salesCount: result.sales.length,
    sales: result.sales
  };
}

export function parseEbayListingsFromRss(xml, { isSold = false } = {}) {
  if (!xml || typeof xml !== "string" || !xml.includes("<item")) return [];
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(xml)) !== null) {
    const block = m[1];
    const titleMatch = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, "").trim() : "";
    if (!title || /^shop on ebay$/i.test(title)) continue;
    const linkMatch = block.match(/<link>([^<]+)<\/link>/i);
    const url = linkMatch ? linkMatch[1].trim() : "";
    const pubMatch = block.match(/<pubDate>([^<]+)<\/pubDate>/i);
    const date = pubMatch ? parseDateToIso(pubMatch[1]) : "";
    const priceMatch = block.match(/(?:CurrentPrice|BuyItNowPrice)[^>]*>\s*([0-9,]+(?:\.[0-9]{1,2})?)/i)
      || block.match(/\$([0-9,]+\.[0-9]{2})/);
    if (!priceMatch) continue;
    const price = Number(String(priceMatch[1]).replace(/,/g, ""));
    if (!isReasonableVinylPrice(price)) continue;
    const rounded = Math.round(price * 100) / 100;
    items.push({
      title: title.slice(0, 120),
      price: rounded,
      formatted: formatMoney(rounded, "USD"),
      date,
      url,
      isSold: Boolean(isSold),
      source: "ebay"
    });
    if (items.length >= 20) break;
  }
  return items;
}

export function parseEbayListingsFromHtml(html, { isSold = false } = {}) {
  if (!html || typeof html !== "string") return [];
  const items = [];
  // Match both legacy .s-item and modern .s-card listing blocks
  const blockRe = /<li[^>]*class="[^"]*(?:s-item|s-card)[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = blockRe.exec(html)) !== null) {
    const block = m[1];
    if (/shop on ebay/i.test(block)) continue;
    const priceMatch = block.match(/class="[^"]*(?:s-item__price|s-card__price|POSITIVE)[^"]*"[^>]*>(?:<[^>]+>)*\s*\$([0-9,]+(?:\.[0-9]{2})?)/i)
      || block.match(/\$([0-9,]+\.[0-9]{2})/);
    if (!priceMatch) continue;
    const price = Number(String(priceMatch[1]).replace(/,/g, ""));
    if (!isReasonableVinylPrice(price)) continue;
    const rounded = Math.round(price * 100) / 100;
    const titleMatch = block.match(/class="[^"]*(?:s-item__title|s-card__title)[^"]*"[^>]*>(?:<[^>]+>)*([^<]{3,140})/i);
    const title = titleMatch ? titleMatch[1].replace(/^New Listing\s*/i, "").trim() : "";
    const urlMatch = block.match(/href="(https:\/\/www\.ebay\.com\/itm\/[^"?]+)/i);
    const dateMatch = block.match(/Sold\s+((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4})/i);
    items.push({
      title: title.slice(0, 120),
      price: rounded,
      formatted: formatMoney(rounded, "USD"),
      date: dateMatch ? parseDateToIso(dateMatch[1]) : "",
      url: urlMatch ? urlMatch[1] : "",
      isSold: Boolean(isSold),
      source: "ebay"
    });
    if (items.length >= 20) break;
  }
  // Fallback: if no <li> card blocks matched (e.g. minimal HTML snippet), extract direct s-item__price / s-card__price matches
  if (items.length === 0) {
    const priceOnlyRe = /class="[^"]*(?:s-item__price|s-card__price)[^"]*"[^>]*>(?:<[^>]+>)*\s*\$([0-9,]+(?:\.[0-9]{2})?)/gi;
    let pm;
    while ((pm = priceOnlyRe.exec(html)) !== null) {
      const price = Number(String(pm[1]).replace(/,/g, ""));
      if (!isReasonableVinylPrice(price)) continue;
      const rounded = Math.round(price * 100) / 100;
      const urlMatch = html.match(/href="(https:\/\/www\.ebay\.com\/itm\/[^"?]+)/i);
      items.push({
        title: "",
        price: rounded,
        formatted: formatMoney(rounded, "USD"),
        date: "",
        url: urlMatch ? urlMatch[1] : "",
        isSold: Boolean(isSold),
        source: "ebay"
      });
      if (items.length >= 12) break;
    }
  }
  return items;
}

/**
 * Extract the lowest plausible vinyl price (and optional product URL) from store HTML.
 * Supports JSON-LD, OpenGraph price tags, Amazon a-offscreen / a-price-whole,
 * eBay s-item__price, and currency patterns near matching product text.
 */
export function parseAmazonSearchHtml(html, { title = "", artist = "" } = {}) {
  if (!html || typeof html !== "string") {
    return { priceNum: null, formatted: "", currency: "USD", productUrl: "" };
  }
  const hasResultCards = /data-component-type="s-search-result"|data-asin="[A-Z0-9]{10}"/i.test(html);
  const isVinylText = (txt) => /\b(vinyl|lp|180\s*g|180-gram|2lp|3lp|gatefold|record)\b/i.test(txt);
  const isNonVinylOnly = (txt) =>
    /\b(audio cd|compact disc|mp3|streaming|cassette|blu-ray|dvd|paperback|hardcover|kindle)\b/i.test(txt) &&
    !isVinylText(txt);

  if (hasResultCards) {
    // Split on each search result card that carries a 10-char ASIN
    const cardRe = /<div[^>]*data-asin="([A-Z0-9]{10})"[^>]*data-component-type="s-search-result"[^>]*>([\s\S]*?)(?=<div[^>]*data-asin="[A-Z0-9]{10}"[^>]*data-component-type="s-search-result"|<\/body>|$)/gi;
    const matchedCards = [];
    let cm;
    while ((cm = cardRe.exec(html)) !== null) {
      const asin = cm[1];
      const block = cm[2] || "";
      if (!asin) continue;
      // Skip sponsored/ad placements
      if (/AdHolder|puis-sponsored-label|Sponsored<\/span>/i.test(block.slice(0, 1200))) continue;
      // Extract readable text from headings, links, and format badges inside this card
      const textOnly = block
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&#x27;|&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, " ")
        .trim();
      if (isNonVinylOnly(textOnly)) continue;
      if (!isVinylText(textOnly)) continue;
      if ((artist || title) && !matchesRetailerProduct(textOnly, { artist, title })) continue;

      // Extract price strictly from THIS SAME card
      let priceNum = null;
      const offMatch = block.match(/class="a-offscreen"[^>]*>\s*\$([0-9,]+(?:\.[0-9]{2})?)\s*</i);
      if (offMatch) {
        const n = Number(offMatch[1].replace(/,/g, ""));
        if (isReasonableVinylPrice(n)) priceNum = n;
      }
      if (priceNum == null) {
        const wholeMatch = block.match(/class="a-price-whole"[^>]*>([0-9,]+)[^<]*<span[^>]*class="a-price-decimal"[^>]*>\.<\/span><\/span><span[^>]*class="a-price-fraction"[^>]*>([0-9]{2})/i);
        if (wholeMatch) {
          const n = Number(`${wholeMatch[1].replace(/,/g, "")}.${wholeMatch[2]}`);
          if (isReasonableVinylPrice(n)) priceNum = n;
        }
      }
      if (priceNum != null) {
        matchedCards.push({
          priceNum,
          formatted: formatMoney(priceNum, "USD"),
          currency: "USD",
          productUrl: `https://www.amazon.com/dp/${asin}`
        });
      }
    }
    if (!matchedCards.length) {
      return { priceNum: null, formatted: "", currency: "USD", productUrl: "" };
    }
    matchedCards.sort((a, b) => a.priceNum - b.priceNum);
    return matchedCards[0];
  }

  // Fallback for minimal non-card snippets (e.g. unit test fixtures)
  const dpMatch = html.match(/href="(\/[^"]*\/dp\/([A-Z0-9]{10})[^"]*)"/i);
  const offMatch = html.match(/class="a-offscreen"[^>]*>\s*\$([0-9,]+(?:\.[0-9]{2})?)\s*</i);
  if (dpMatch && offMatch) {
    const snippetText = `${dpMatch[1].replace(/[-_/]+/g, " ")} ${html.replace(/<[^>]+>/g, " ")}`;
    if (!isNonVinylOnly(snippetText) && (!(artist || title) || matchesRetailerProduct(snippetText, { artist, title }))) {
      const n = Number(offMatch[1].replace(/,/g, ""));
      if (isReasonableVinylPrice(n)) {
        return {
          priceNum: n,
          formatted: formatMoney(n, "USD"),
          currency: "USD",
          productUrl: `https://www.amazon.com/dp/${dpMatch[2]}`
        };
      }
    }
  }
  return { priceNum: null, formatted: "", currency: "USD", productUrl: "" };
}

export function extractShopifySearchVariants(html, { artist = "", title = "", domain = "" } = {}) {
  if (!html || typeof html !== "string") return { foundPayload: false, match: null };
  const idx = html.indexOf("search_submitted");
  if (idx === -1) return { foundPayload: false, match: null };
  const slice = html.slice(idx, idx + 80000);
  const pvIdx = slice.indexOf('"productVariants"');
  const pvEscIdx = slice.indexOf('\\"productVariants\\"');
  if (pvIdx === -1 && pvEscIdx === -1) return { foundPayload: false, match: null };

  // Decode escaped JSON string if embedded inside a JS string literal
  const rawSegment = pvEscIdx !== -1 && (pvIdx === -1 || pvEscIdx < pvIdx)
    ? slice.slice(pvEscIdx).replace(/\\"/g, '"').replace(/\\\//g, "/").replace(/\\u0026/g, "&")
    : slice.slice(pvIdx).replace(/\\\//g, "/").replace(/\\u0026/g, "&");

  const startBracket = rawSegment.indexOf("[");
  if (startBracket === -1) return { foundPayload: false, match: null };
  // Balanced bracket scan for the productVariants array
  let depth = 0;
  let inStr = false;
  let esc = false;
  let endBracket = -1;
  for (let i = startBracket; i < rawSegment.length; i++) {
    const ch = rawSegment[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\") { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) { endBracket = i; break; }
    }
  }
  if (endBracket === -1) return { foundPayload: false, match: null };

  let variants = [];
  try {
    variants = JSON.parse(rawSegment.slice(startBracket, endBracket + 1));
  } catch {
    return { foundPayload: false, match: null };
  }
  if (!Array.isArray(variants)) return { foundPayload: false, match: null };

  const candidates = [];
  for (const v of variants) {
    const prod = (v && v.product) || {};
    const prodTitle = String(prod.title || prod.untranslatedTitle || "").trim();
    const vendor = String(prod.vendor || "").trim();
    const combined = `${prodTitle} ${vendor}`.trim();
    if (!combined) continue;
    if ((artist || title) && !matchesRetailerProduct(combined, { artist, title })) continue;
    const priceNum = Number(v?.price?.amount);
    if (!isReasonableVinylPrice(priceNum)) continue;
    const rawUrl = String(prod.url || "").split("?")[0].trim();
    if (!rawUrl) continue;
    const cleanUrl = rawUrl.startsWith("http") ? rawUrl : (domain ? `https://${domain}${rawUrl}` : rawUrl);
    const isVinyl = /\b(vinyl|lp|180g|2lp|3lp|12"|7"|record)\b/i.test(`${prodTitle} ${v.title || ""}`);
    const isNonVinyl = /\b(cd|cassette|t-shirt|hoodie|slipmat|book|turntable|needle|cartridge)\b/i.test(prodTitle) && !isVinyl;
    if (isNonVinyl) continue;
    candidates.push({
      priceNum,
      formatted: formatMoney(priceNum, v?.price?.currencyCode || "USD"),
      currency: v?.price?.currencyCode || "USD",
      productUrl: cleanUrl,
      isVinyl
    });
  }
  if (!candidates.length) return { foundPayload: true, match: null };
  candidates.sort((a, b) => (b.isVinyl ? 1 : 0) - (a.isVinyl ? 1 : 0) || a.priceNum - b.priceNum);
  return { foundPayload: true, match: candidates[0] };
}

export function extractPriceFromHtml(html, { title = "", artist = "", domain = "", store = "" } = {}) {
  if (!html || typeof html !== "string") return { priceNum: null, formatted: "", currency: "USD", productUrl: "" };
  const candidates = [];

  const pushCandidate = (rawVal, currency = "USD", weight = 1) => {
    const cleaned = String(rawVal || "").replace(/,/g, "").trim();
    const num = Number(cleaned);
    if (isReasonableVinylPrice(num)) {
      candidates.push({ num, currency: currency || "USD", weight });
    }
  };

  // 1. Store-specific high-precision selectors
  if (store === "amazon") {
    return parseAmazonSearchHtml(html, { title, artist });
  }

  if (store === "ebay") {
    const ebayRe = /class="[^"]*s-item__price[^"]*"[^>]*>(?:<[^>]+>)*\s*\$([0-9,]+(?:\.[0-9]{2})?)/gi;
    let m;
    while ((m = ebayRe.exec(html)) !== null) {
      pushCandidate(m[1], "USD", 3);
    }
  }

  // 2. JSON-LD, Next.js __NEXT_DATA__, & RSC escaped JSON offers
  const jsonLdPriceRe = /(?:\\?"|")(?:lowPrice|price|price_usd|retailPrice|unitPrice|minPrice|amount)(?:\\?"|")\s*:\s*(?:\\?"|")?([0-9]+(?:\.[0-9]{1,2})?)(?:\\?"|")?/gi;
  let jm;
  while ((jm = jsonLdPriceRe.exec(html)) !== null) {
    pushCandidate(jm[1], "USD", 2);
  }
  const formattedPriceRe = /(?:\\?"|")(?:formattedPrice|displayPrice)(?:\\?"|")\s*:\s*(?:\\?"|")\$([0-9,]+(?:\.[0-9]{2})?)(?:\\?"|")/gi;
  let fm;
  while ((fm = formattedPriceRe.exec(html)) !== null) {
    pushCandidate(fm[1], "USD", 3);
  }

  // 3. OpenGraph / meta product:price:amount
  const metaPriceRe = /property="(?:product|og):price:amount"\s+content="([0-9]+(?:\.[0-9]{1,2})?)"/gi;
  let mm;
  while ((mm = metaPriceRe.exec(html)) !== null) {
    pushCandidate(mm[1], "USD", 2);
  }

  // 4. Generic currency patterns near title/artist or anywhere in product cards
  if (candidates.length === 0) {
    const tokens = [title, artist]
      .join(" ")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(w => w.length >= 3);
    const priceRe = /\$\s*([0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2})\b/g;
    let pm;
    while ((pm = priceRe.exec(html)) !== null) {
      const idx = pm.index;
      const windowText = html.slice(Math.max(0, idx - 350), Math.min(html.length, idx + 350)).toLowerCase();
      // Skip obvious shipping / coupon / promo / cart threshold prices
      if (/free shipping|shipping|save \$|off orders|gift card|cart total/i.test(windowText)) continue;
      const matchesToken = tokens.length === 0 || tokens.some(t => windowText.includes(t));
      pushCandidate(pm[1], "USD", matchesToken ? 2 : 1);
      if (candidates.length >= 12) break;
    }
  }

  if (candidates.length === 0) {
    return { priceNum: null, formatted: "", currency: "USD", productUrl: "" };
  }

  // Prefer highest weight tier, then lowest reasonable price within that tier
  const maxWeight = Math.max(...candidates.map(c => c.weight));
  const bestTier = candidates.filter(c => c.weight === maxWeight).sort((a, b) => a.num - b.num);
  const chosen = bestTier[0];

  // Try extracting a direct product link if domain is given
  let productUrl = "";
  if (domain && store === "amazon") {
    const dpMatch = html.match(/href="(\/[^"]*\/dp\/[A-Z0-9]{10}[^"]*)"/i);
    if (dpMatch && dpMatch[1]) productUrl = `https://${domain}${dpMatch[1].replace(/&amp;/g, "&")}`;
  } else if (domain && store === "ebay") {
    const itmMatch = html.match(/href="(https:\/\/www\.ebay\.com\/itm\/[^"?]+)"/i);
    if (itmMatch && itmMatch[1]) productUrl = itmMatch[1];
  } else if (domain && store === "roughtrade") {
    const rtRe = /href="(\/en-us\/product\/[^"?#]+)"/gi;
    let rtm;
    while ((rtm = rtRe.exec(html)) !== null) {
      const slugText = rtm[1].replace(/[-_/]+/g, " ");
      if (matchesRetailerProduct(slugText, { artist, title })) {
        productUrl = `https://${domain}${rtm[1]}`;
        break;
      }
    }
  } else if (domain && store === "bandcamp") {
    const tokens = [artist, title].join(" ").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3);
    const bcRe = /href="(https:\/\/[a-z0-9-]+\.bandcamp\.com\/album\/[a-z0-9_-]+)(?:[?"&#]|")/gi;
    let bm;
    while ((bm = bcRe.exec(html)) !== null) {
      const candidate = bm[1];
      const lowerUrl = candidate.toLowerCase();
      if (!tokens.length || tokens.some(t => lowerUrl.includes(t))) {
        productUrl = candidate;
        break;
      }
    }
  }

  return {
    priceNum: chosen.num,
    formatted: formatMoney(chosen.num, chosen.currency),
    currency: chosen.currency,
    productUrl
  };
}

async function lookupDiscogsOfferings({ releaseId, artist, title, authHeader }) {
  const headers = {
    "User-Agent": USER_AGENT,
    "Accept": "application/vnd.discogs.v2.discogs+json"
  };
  if (authHeader) headers["Authorization"] = authHeader;

  let resolvedReleaseId = String(releaseId || "").replace(/[^0-9]/g, "");
  const queryText = [artist, title].filter(Boolean).join(" ").trim();
  const searchUrl = `https://www.discogs.com/sell/list?q=${encodeURIComponent(queryText)}&format=Vinyl`;

  // If no Discogs releaseId yet, try finding top vinyl release via Discogs search
  if (!resolvedReleaseId && queryText) {
    try {
      const sParams = new URLSearchParams({ q: queryText, type: "release", format: "vinyl", per_page: "3" });
      const sRes = await fetchWithTimeout(`https://api.discogs.com/database/search?${sParams.toString()}`, { headers });
      if (sRes.ok) {
        const sData = await sRes.json().catch(() => ({}));
        if (Array.isArray(sData.results) && sData.results[0] && sData.results[0].id) {
          resolvedReleaseId = String(sData.results[0].id);
        }
      }
    } catch {}
  }

  const marketplaceUrl = resolvedReleaseId
    ? `https://www.discogs.com/sell/release/${encodeURIComponent(resolvedReleaseId)}?ev=rb`
    : searchUrl;

  if (!resolvedReleaseId) {
    return {
      source: "discogs",
      name: "Discogs Marketplace",
      live: false,
      lowestPrice: "",
      numForSale: null,
      currency: "USD",
      url: marketplaceUrl,
      statusText: "Browse live collector listings"
    };
  }

  try {
    const releasePageUrl = `https://www.discogs.com/release/${encodeURIComponent(resolvedReleaseId)}`;
    const salesHistoryUrl = `${releasePageUrl}#release-stats`;
    const legacySalesHistoryUrl = `https://www.discogs.com/sell/history/${encodeURIComponent(resolvedReleaseId)}`;
    const htmlFetchHeaders = {
      "User-Agent": BROWSER_UA,
      "Accept": "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.9"
    };
    const [statsRes, suggRes, releasePageRes] = await Promise.all([
      fetchWithTimeout(
        `https://api.discogs.com/marketplace/stats/${encodeURIComponent(resolvedReleaseId)}?curr_abbr=USD`,
        { headers }
      ),
      authHeader
        ? fetchWithTimeout(
            `https://api.discogs.com/marketplace/price_suggestions/${encodeURIComponent(resolvedReleaseId)}`,
            { headers }
          ).catch(() => null)
        : Promise.resolve(null),
      fetchWithTimeout(releasePageUrl, { headers: htmlFetchHeaders }, 3800).catch(() => null)
    ]);

    let salesHistory = null;
    if (releasePageRes && releasePageRes.ok) {
      const releaseHtml = await releasePageRes.text().catch(() => "");
      salesHistory = parseDiscogsSalesHistoryHtml(releaseHtml);
    }
    if (!salesHistory) {
      const legacyRes = await fetchWithTimeout(legacySalesHistoryUrl, { headers: htmlFetchHeaders }, 2500).catch(() => null);
      if (legacyRes && legacyRes.ok) {
        const histHtml = await legacyRes.text().catch(() => "");
        salesHistory = parseDiscogsSalesHistoryHtml(histHtml);
      }
    }

    let conditionPrices = null;
    if (suggRes && suggRes.ok) {
      const sugg = await suggRes.json().catch(() => ({}));
      const pickGrade = (key) => {
        const entry = sugg && sugg[key];
        if (!entry || entry.value == null) return null;
        const val = Number(entry.value);
        if (!Number.isFinite(val) || val <= 0) return null;
        const cur = entry.currency || "USD";
        return { value: Math.round(val * 100) / 100, currency: cur, formatted: formatMoney(val, cur) };
      };
      const parsed = {
        mint: pickGrade("Mint (M)"),
        nearMint: pickGrade("Near Mint (NM or M-)"),
        vgPlus: pickGrade("Very Good Plus (VG+)"),
        vg: pickGrade("Very Good (VG)")
      };
      if (parsed.mint || parsed.nearMint || parsed.vgPlus || parsed.vg) {
        conditionPrices = parsed;
      }
    }

    if (statsRes && statsRes.ok) {
      const stats = await statsRes.json().catch(() => ({}));
      const lpNum = stats.lowest_price && stats.lowest_price.value != null ? Number(stats.lowest_price.value) : null;
      const lp = Number.isFinite(lpNum) && lpNum > 0
        ? formatMoney(lpNum, stats.lowest_price.currency || "USD")
        : "";
      const count = typeof stats.num_for_sale === "number" ? stats.num_for_sale : null;
      return {
        source: "discogs",
        name: "Discogs Marketplace",
        releaseId: resolvedReleaseId,
        live: Boolean(lp || count !== null || conditionPrices),
        lowestPrice: lp,
        lowestPriceValue: Number.isFinite(lpNum) && lpNum > 0 ? Math.round(lpNum * 100) / 100 : null,
        numForSale: count,
        currency: (stats.lowest_price && stats.lowest_price.currency) || "USD",
        conditionPrices,
        salesHistory,
        salesHistoryUrl,
        url: marketplaceUrl,
        statusText: count === 0
          ? "0 copies currently for sale"
          : (lp ? `From ${lp}${count != null ? ` · ${count} for sale` : ""}` : (count != null ? `${count} copies for sale` : "Browse marketplace"))
      };
    }
  } catch {}

  return {
    source: "discogs",
    name: "Discogs Marketplace",
    releaseId: resolvedReleaseId,
    live: false,
    lowestPrice: "",
    numForSale: null,
    currency: "USD",
    url: marketplaceUrl,
    statusText: "Browse current Discogs offerings"
  };
}

async function lookupEbayOfferings({ artist, title }) {
  const q = [cleanRetailerQuery(artist, title), "vinyl LP"].filter(Boolean).join(" ").trim();
  const activeUrl = `https://www.ebay.com/sch/176985/i.html?_nkw=${encodeURIComponent(q)}&_sop=15`;
  const activeRssUrl = `${activeUrl}&_rss=1`;
  const soldUrl = `https://www.ebay.com/sch/176985/i.html?_nkw=${encodeURIComponent(q)}&LH_Sold=1&LH_Complete=1&_sop=13`;
  const soldRssUrl = `${soldUrl}&_rss=1`;

  if (!q) {
    return {
      source: "ebay",
      name: "eBay Vinyl",
      live: false,
      lowestPrice: "",
      listingCount: null,
      soldLowest: "",
      soldMedian: "",
      soldMedianValue: null,
      soldCount: null,
      recentSales: [],
      url: activeUrl,
      soldUrl,
      statusText: "Check active & sold vinyl listings"
    };
  }

  const htmlHeaders = {
    "User-Agent": BROWSER_UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9",
    "Accept-Language": "en-US,en;q=0.9"
  };

  const fetchActive = async () => {
    const clientId = (process.env.EBAY_CLIENT_ID || "").trim();
    const clientSecret = (process.env.EBAY_CLIENT_SECRET || "").trim();

    // 1. Official eBay Browse API when configured
    if (clientId && clientSecret) {
      try {
        const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
        const tokRes = await fetchWithTimeout("https://api.ebay.com/identity/v1/oauth2/token", {
          method: "POST",
          headers: {
            "Authorization": `Basic ${basic}`,
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: "grant_type=client_credentials&scope=https%3A%2F%2Fapi.ebay.com%2Foauth%2Fapi_scope"
        });
        const tokData = await tokRes.json().catch(() => ({}));
        if (tokRes.ok && tokData.access_token) {
          const sParams = new URLSearchParams({
            q,
            category_ids: "176985",
            sort: "price",
            limit: "8"
          });
          const res = await fetchWithTimeout(
            `https://api.ebay.com/buy/browse/v1/item_summary/search?${sParams.toString()}`,
            { headers: { Authorization: `Bearer ${tokData.access_token}` } }
          );
          if (res.ok) {
            const data = await res.json().catch(() => ({}));
            const items = Array.isArray(data.itemSummaries) ? data.itemSummaries : [];
            const priced = items
              .map(it => ({
                price: it.price && it.price.value ? Number(it.price.value) : null,
                currency: (it.price && it.price.currency) || "USD",
                url: it.itemWebUrl || ""
              }))
              .filter(it => isReasonableVinylPrice(it.price))
              .sort((a, b) => a.price - b.price);
            if (priced.length) {
              const total = typeof data.total === "number" ? data.total : priced.length;
              return {
                lowestPrice: formatMoney(priced[0].price, priced[0].currency),
                lowestValue: Math.round(priced[0].price * 100) / 100,
                count: total,
                url: priced[0].url || activeUrl
              };
            }
          }
        }
      } catch {}
    }

    // 2. Public eBay RSS + HTML fallback for active listings
    try {
      const rssRes = await fetchWithTimeout(activeRssUrl, { headers: htmlHeaders }, 3000).catch(() => null);
      if (rssRes && rssRes.ok) {
        const xml = await rssRes.text();
        const rssItems = parseEbayListingsFromRss(xml, { isSold: false });
        if (rssItems.length) {
          rssItems.sort((a, b) => a.price - b.price);
          return {
            lowestPrice: rssItems[0].formatted,
            lowestValue: rssItems[0].price,
            count: rssItems.length,
            url: rssItems[0].url || activeUrl
          };
        }
      }
    } catch {}

    try {
      const htmlRes = await fetchWithTimeout(activeUrl, { headers: htmlHeaders }, 3500);
      if (htmlRes && htmlRes.ok) {
        const html = await htmlRes.text();
        const items = parseEbayListingsFromHtml(html, { isSold: false });
        if (items.length) {
          items.sort((a, b) => a.price - b.price);
          return {
            lowestPrice: items[0].formatted,
            lowestValue: items[0].price,
            count: items.length,
            url: items[0].url || activeUrl
          };
        }
        const parsed = extractPriceFromHtml(html, { title, artist, domain: "www.ebay.com", store: "ebay" });
        if (parsed.formatted) {
          return {
            lowestPrice: parsed.formatted,
            lowestValue: parsed.priceNum,
            count: null,
            url: parsed.productUrl || activeUrl
          };
        }
      }
    } catch {}
    return null;
  };

  const fetchSold = async () => {
    try {
      const rssRes = await fetchWithTimeout(soldRssUrl, { headers: htmlHeaders }, 3000).catch(() => null);
      if (rssRes && rssRes.ok) {
        const xml = await rssRes.text();
        const rssItems = parseEbayListingsFromRss(xml, { isSold: true });
        if (rssItems.length) return rssItems;
      }
    } catch {}
    try {
      const htmlRes = await fetchWithTimeout(soldUrl, { headers: htmlHeaders }, 3500).catch(() => null);
      if (htmlRes && htmlRes.ok) {
        const html = await htmlRes.text();
        const items = parseEbayListingsFromHtml(html, { isSold: true });
        if (items.length) return items;
      }
    } catch {}
    return [];
  };

  const [active, soldItems] = await Promise.all([fetchActive(), fetchSold()]);
  const soldPrices = soldItems.map(it => it.price).filter(isReasonableVinylPrice);
  const soldLowNum = soldPrices.length ? Math.min(...soldPrices) : null;
  const soldHighNum = soldPrices.length ? Math.max(...soldPrices) : null;
  const soldMedNum = computeMedian(soldPrices);

  const statusParts = [];
  if (active && active.lowestPrice) {
    statusParts.push(`Active from ${active.lowestPrice}${active.count ? ` (${active.count})` : ""}`);
  }
  if (soldMedNum) {
    statusParts.push(`Sold median ${formatMoney(soldMedNum, "USD")}${soldItems.length ? ` (${soldItems.length})` : ""}`);
  }

  return {
    source: "ebay",
    name: "eBay Vinyl",
    live: Boolean((active && active.lowestPrice) || soldMedNum),
    lowestPrice: (active && active.lowestPrice) || "",
    lowestValue: (active && active.lowestValue) || null,
    listingCount: (active && active.count) || null,
    soldLowest: soldLowNum ? formatMoney(soldLowNum, "USD") : "",
    soldMedian: soldMedNum ? formatMoney(soldMedNum, "USD") : "",
    soldMedianValue: soldMedNum,
    soldHigh: soldHighNum ? formatMoney(soldHighNum, "USD") : "",
    soldCount: soldItems.length || null,
    recentSales: soldItems.slice(0, 6),
    url: (active && active.url) || activeUrl,
    soldUrl,
    statusText: statusParts.length ? statusParts.join(" · ") : "Browse active & sold vinyl listings"
  };
}

async function lookupAmazonOfferings({ artist, title }) {
  const qVinyl = encodeURIComponent([cleanRetailerQuery(artist, title), "vinyl LP"].filter(Boolean).join(" "));
  const searchUrl = `https://www.amazon.com/s?k=${qVinyl}&i=popular`;
  if (!artist && !title) {
    return {
      source: "amazon",
      name: "Amazon Vinyl",
      live: false,
      lowestPrice: "",
      url: searchUrl,
      statusText: "Check new & third-party vinyl prices"
    };
  }
  try {
    const res = await fetchWithTimeout(searchUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9"
      }
    }, 3500);
    if (res.ok) {
      const html = await res.text();
      const parsed = extractPriceFromHtml(html, { title, artist, domain: "www.amazon.com", store: "amazon" });
      if (parsed.formatted) {
        return {
          source: "amazon",
          name: "Amazon Vinyl",
          live: true,
          lowestPrice: parsed.formatted,
          url: parsed.productUrl || searchUrl,
          statusText: `From ${parsed.formatted} · New & third-party`
        };
      }
    }
  } catch {}

  return {
    source: "amazon",
    name: "Amazon Vinyl",
    live: false,
    lowestPrice: "",
    url: searchUrl,
    statusText: "Check new & third-party vinyl prices"
  };
}

async function lookupShopifyRetailer({ id, name, domain, searchUrl, fallbackStatus, artist, title }) {
  const q = cleanRetailerQuery(artist, title);
  if (!q) {
    return { id, name, live: false, price: "", url: searchUrl, statusText: fallbackStatus || "Search vinyl stock" };
  }
  // 1. Shopify predictive search JSON
  try {
    const suggestUrl = `https://${domain}/search/suggest.json?q=${encodeURIComponent(q)}&resources[type]=product&resources[limit]=4`;
    const res = await fetchWithTimeout(suggestUrl, { headers: { "User-Agent": USER_AGENT } }, 3000);
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      const products = data?.resources?.results?.products || [];
      const match = products.find(p => matchesRetailerProduct(`${p.title || ""} ${p.vendor || ""}`, { artist, title }));
      if (match && match.price) {
        const formatted = formatMoney(match.price, "USD");
        if (formatted) {
          const prodUrl = match.url && match.url.startsWith("http") ? match.url : `https://${domain}${match.url || ""}`;
          return {
            id,
            name,
            live: true,
            price: formatted,
            inStock: match.available !== false,
            url: prodUrl,
            statusText: `${formatted}${match.available === false ? " · Out of stock" : " · In stock"}`
          };
        }
      }
    }
  } catch {}

  // 2. HTML fallback if Shopify suggest didn't return a match
  try {
    const htmlRes = await fetchWithTimeout(searchUrl, {
      headers: { "User-Agent": BROWSER_UA, "Accept": "text/html" }
    }, 3000);
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const shopifyParsed = extractShopifySearchVariants(html, { artist, title, domain });
      if (shopifyParsed.match) {
        return {
          id,
          name,
          live: true,
          price: shopifyParsed.match.formatted,
          inStock: true,
          url: shopifyParsed.match.productUrl || searchUrl,
          statusText: `${shopifyParsed.match.formatted} · Vinyl listing`
        };
      }
      if (!shopifyParsed.foundPayload) {
        const parsed = extractPriceFromHtml(html, { title, artist, domain, store: id });
        if (parsed.formatted) {
          return {
            id,
            name,
            live: true,
            price: parsed.formatted,
            inStock: true,
            url: parsed.productUrl || searchUrl,
            statusText: `${parsed.formatted} · Vinyl listing`
          };
        }
      }
    }
  } catch {}

  // 3. Title-only fallback if artist+title returned no price (e.g. compilations or differing artist credit)
  if (title && q.toLowerCase() !== String(title).trim().toLowerCase()) {
    try {
      const titleSearchUrl = searchUrl.replace(/([?&]q=)[^&]*/i, `$1${encodeURIComponent(String(title).trim())}`);
      const htmlRes = await fetchWithTimeout(titleSearchUrl, {
        headers: { "User-Agent": BROWSER_UA, "Accept": "text/html" }
      }, 3000);
      if (htmlRes.ok) {
        const html = await htmlRes.text();
        const shopifyParsed = extractShopifySearchVariants(html, { artist: "", title, domain });
        if (shopifyParsed.match) {
          return {
            id,
            name,
            live: true,
            price: shopifyParsed.match.formatted,
            inStock: true,
            url: shopifyParsed.match.productUrl || titleSearchUrl,
            statusText: `${shopifyParsed.match.formatted} · Vinyl listing`
          };
        }
        if (!shopifyParsed.foundPayload) {
          const parsed = extractPriceFromHtml(html, { title, artist: "", domain, store: id });
          if (parsed.formatted) {
            return {
              id,
              name,
              live: true,
              price: parsed.formatted,
              inStock: true,
              url: parsed.productUrl || titleSearchUrl,
              statusText: `${parsed.formatted} · Vinyl listing`
            };
          }
        }
      }
    } catch {}
  }

  // 4. Rough Trade API-backed Algolia search (when configured) & direct product slug fallback
  if (id === "roughtrade") {
    const algoliaAppId = (process.env.ROUGHTRADE_ALGOLIA_APP_ID || "").trim();
    const algoliaKey = (process.env.ROUGHTRADE_ALGOLIA_API_KEY || "").trim();
    const algoliaIndex = (process.env.ROUGHTRADE_ALGOLIA_INDEX || "products_us").trim();
    if (algoliaAppId && algoliaKey) {
      try {
        const algRes = await fetchWithTimeout(
          `https://${encodeURIComponent(algoliaAppId)}-dsn.algolia.net/1/indexes/${encodeURIComponent(algoliaIndex)}/query`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Algolia-Application-Id": algoliaAppId,
              "X-Algolia-API-Key": algoliaKey
            },
            body: JSON.stringify({ query: q, hitsPerPage: 6 })
          },
          3000
        );
        if (algRes.ok) {
          const algData = await algRes.json().catch(() => ({}));
          const hits = Array.isArray(algData.hits) ? algData.hits : [];
          const hit = hits.find(h => matchesRetailerProduct(`${h.artist || h.artist_name || ""} ${h.title || h.name || ""}`, { artist, title }));
          if (hit) {
            const rawPrice = hit.price_usd ?? hit.price ?? hit.retailPrice ?? hit.minPrice;
            const formatted = formatMoney(rawPrice, "USD");
            const slugPath = hit.slug ? (String(hit.slug).startsWith("/") ? hit.slug : `/en-us/product/${hit.slug}`) : "";
            const prodUrl = hit.url && String(hit.url).startsWith("http")
              ? hit.url
              : (slugPath ? `https://${domain}${slugPath}` : searchUrl);
            if (formatted) {
              return {
                id,
                name,
                live: true,
                price: formatted,
                inStock: hit.in_stock !== false && hit.available !== false,
                url: prodUrl,
                statusText: `${formatted}${hit.in_stock === false || hit.available === false ? " · Out of stock" : " · In stock"}`
              };
            }
          }
        }
      } catch {}
    }

    const titleSlug = slugifySegment(title);
    const rawArtist = String(artist || "").trim();
    const isGenericArtist = !rawArtist || /^(various|various artists|v\/a|va|unknown|unknown artist|soundtrack|ost)$/i.test(rawArtist);
    if (titleSlug) {
      const slugCandidates = isGenericArtist
        ? [`/en-us/product/various/${titleSlug}`, `/en-us/product/various-artists/${titleSlug}`]
        : [`/en-us/product/${slugifySegment(rawArtist)}/${titleSlug}`];
      for (const path of slugCandidates) {
        const directUrl = `https://${domain}${path}`;
        try {
          const directRes = await fetchWithTimeout(directUrl, {
            headers: { "User-Agent": BROWSER_UA, "Accept": "text/html" }
          }, 2500);
          if (directRes.ok) {
            const directHtml = await directRes.text();
            const parsed = extractPriceFromHtml(directHtml, { title, artist, domain, store: id });
            if (parsed.formatted) {
              return {
                id,
                name,
                live: true,
                price: parsed.formatted,
                inStock: true,
                url: directUrl,
                statusText: `${parsed.formatted} · Vinyl listing`
              };
            }
          }
        } catch {}
      }
    }
  }

  return { id, name, live: false, price: "", url: searchUrl, statusText: fallbackStatus || "Check current stock & price" };
}

async function lookupHtmlRetailer({ id, name, domain, searchUrl, fallbackStatus, artist, title }) {
  const q = [artist, title].filter(Boolean).join(" ").trim();
  if (!q) {
    return { id, name, live: false, price: "", url: searchUrl, statusText: fallbackStatus || "Check current stock & price" };
  }
  try {
    const res = await fetchWithTimeout(searchUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9"
      }
    }, 3500);
    if (res.ok) {
      const html = await res.text();
      const parsed = extractPriceFromHtml(html, { title, artist, domain, store: id });
      if (parsed.formatted) {
        return {
          id,
          name,
          live: true,
          price: parsed.formatted,
          inStock: true,
          url: parsed.productUrl || searchUrl,
          statusText: `${parsed.formatted} · Live store price`
        };
      }
    }
  } catch {}
  return { id, name, live: false, price: "", url: searchUrl, statusText: fallbackStatus || "Check current stock & price" };
}

async function lookupBandcampRetailer({ searchUrl, artist, title }) {
  const q = [artist, title].filter(Boolean).join(" ").trim();
  const base = {
    id: "bandcamp",
    name: "Bandcamp",
    live: false,
    price: "",
    url: searchUrl,
    statusText: "Direct from artist & label"
  };
  if (!q) return base;
  try {
    const res = await fetchWithTimeout(searchUrl, {
      headers: { "User-Agent": BROWSER_UA, "Accept": "text/html" }
    }, 3000);
    if (res.ok) {
      const html = await res.text();
      const parsed = extractPriceFromHtml(html, { title, artist, domain: "bandcamp.com", store: "bandcamp" });
      if (parsed.formatted) {
        return {
          ...base,
          live: true,
          price: parsed.formatted,
          url: parsed.productUrl || searchUrl,
          statusText: `${parsed.formatted} · Direct from artist`
        };
      }
      // If search page returned a direct Bandcamp album URL, inspect album page for vinyl/LP price
      if (parsed.productUrl) {
        try {
          const albRes = await fetchWithTimeout(parsed.productUrl, {
            headers: { "User-Agent": BROWSER_UA, "Accept": "text/html" }
          }, 2500);
          if (albRes.ok) {
            const albHtml = await albRes.text();
            const albParsed = extractPriceFromHtml(albHtml, { title, artist, domain: "bandcamp.com", store: "bandcamp" });
            if (albParsed.formatted) {
              return {
                ...base,
                live: true,
                price: albParsed.formatted,
                url: parsed.productUrl,
                statusText: `${albParsed.formatted} · Direct from artist`
              };
            }
          }
        } catch {}
      }
    }
  } catch {}
  return base;
}

export async function handlePricesRequest(req, { historyStore: injectedHistoryStore, storeFactory = null, cacheStore: injectedCacheStore = null } = {}) {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  let body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const artist = String(body.artist || "").trim();
  const title = String(body.title || "").trim();
  const releaseId = String(body.releaseId || "").trim();
  if (!artist && !title && !releaseId) {
    return Response.json({ error: "Missing album artist, title, or releaseId" }, { status: 400 });
  }
  const forceRefresh = Boolean(body.forceRefresh);
  const customRetailersRaw = Array.isArray(body.customRetailers) ? body.customRetailers.slice(0, 8) : [];
  const enabledRetailerIds = Array.isArray(body.enabledRetailerIds) && body.enabledRetailerIds.length > 0
    ? new Set(body.enabledRetailerIds.map(x => String(x || "").trim().toLowerCase()).filter(Boolean))
    : null;
  const customSig = customRetailersRaw.map(r => String(r && (r.id || r.url || r.domain || r.name) || "").trim().toLowerCase()).filter(Boolean).sort().join(",");
  const enabledSig = enabledRetailerIds ? Array.from(enabledRetailerIds).sort().join(",") : "default";
  const priceCacheKey = `prices:v2:${releaseId ? `r-${releaseId}` : hashCacheKey(normalizeCacheToken(artist), normalizeCacheToken(title))}:${hashCacheKey(enabledSig, customSig)}`;
  const priceCacheStore = await openSharedCacheStore(req.url, injectedCacheStore, storeFactory);
  if (!forceRefresh) {
    const hit = await readCacheEntry(priceCacheStore, priceCacheKey, {
      forceRefresh: false,
      useMemoryL1: !injectedCacheStore && !injectedHistoryStore
    });
    if (hit.hit && hit.value && hit.value.ok) {
      return Response.json({ ...hit.value, cached: true, cachedAt: hit.cachedAt });
    }
  }

  const qPlain = encodeURIComponent(cleanRetailerQuery(artist, title));
  const authHeader = buildDiscogsAuthHeader({
    token: body.token,
    oauthToken: body.oauthToken,
    oauthTokenSecret: body.oauthTokenSecret
  });

  const isBuiltInEnabled = (id) => !enabledRetailerIds || enabledRetailerIds.has(id);
  const builtInLookups = [];
  if (isBuiltInEnabled("turntablelab")) {
    builtInLookups.push(lookupShopifyRetailer({
      id: "turntablelab",
      name: "Turntable Lab",
      domain: "www.turntablelab.com",
      searchUrl: `https://www.turntablelab.com/search?type=product&options%5Bprefix%5D=last&q=${qPlain}`,
      fallbackStatus: "Check current stock & price",
      artist,
      title
    }));
  }
  if (isBuiltInEnabled("roughtrade")) {
    builtInLookups.push(lookupShopifyRetailer({
      id: "roughtrade",
      name: "Rough Trade",
      domain: "www.roughtrade.com",
      searchUrl: `https://www.roughtrade.com/en-us/search?q=${qPlain}`,
      fallbackStatus: "Indie pressings & exclusives",
      artist,
      title
    }));
  }
  if (isBuiltInEnabled("acousticsounds")) {
    builtInLookups.push(lookupHtmlRetailer({
      id: "acousticsounds",
      name: "Acoustic Sounds",
      domain: "store.acousticsounds.com",
      searchUrl: `https://store.acousticsounds.com/index.cfm?get=results&searchtext=${qPlain}`,
      fallbackStatus: "Audiophile & 180g pressings",
      artist,
      title
    }));
  }
  if (isBuiltInEnabled("amoeba")) {
    builtInLookups.push(lookupHtmlRetailer({
      id: "amoeba",
      name: "Amoeba Music",
      domain: "www.amoeba.com",
      searchUrl: `https://www.amoeba.com/search/?search_term=${qPlain}&format=vinyl`,
      fallbackStatus: "New & used vinyl catalog",
      artist,
      title
    }));
  }
  if (isBuiltInEnabled("bandcamp")) {
    builtInLookups.push(lookupBandcampRetailer({
      searchUrl: `https://bandcamp.com/search?q=${qPlain}`,
      artist,
      title
    }));
  }

  const customLookups = customRetailersRaw
    .filter(r => r && r.enabled !== false && String(r.name || "").trim() && String(r.searchUrl || r.url || r.domain || "").trim())
    .map((r, idx) => {
      const id = String(r.id || `custom_${idx}`).trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40) || `custom_${idx}`;
      const name = String(r.name || "Custom Store").trim().slice(0, 50);
      let rawUrl = String(r.searchUrl || r.url || r.domain || "").trim();
      if (!/^https?:\/\//i.test(rawUrl)) rawUrl = `https://${rawUrl}`;
      let domain = "";
      try { domain = new URL(rawUrl).hostname; } catch {}
      const searchUrl = rawUrl.includes("{query}")
        ? rawUrl.replace(/\{query\}/g, qPlain)
        : (rawUrl.includes("?") ? `${rawUrl}&q=${qPlain}` : `${rawUrl.replace(/\/+$/, "")}/search?q=${qPlain}`);
      return lookupShopifyRetailer({
        id,
        name,
        domain,
        searchUrl,
        fallbackStatus: "Check store",
        artist,
        title
      }).then(res => (res && res.live && res.price) ? res : lookupHtmlRetailer({
        id,
        name,
        domain,
        searchUrl,
        fallbackStatus: "Check store",
        artist,
        title
      }));
    });

  const [discogs, ebay, amazon, ...retailers] = await Promise.all([
    lookupDiscogsOfferings({ releaseId, artist, title, authHeader }),
    lookupEbayOfferings({ artist, title }),
    lookupAmazonOfferings({ artist, title }),
    ...builtInLookups,
    ...customLookups
  ]);
  const allStores = [discogs, ebay, amazon, ...retailers];
  const pricedStoresCount = allStores.filter(s => Boolean(s && (s.lowestPrice || s.price))).length;

  const parsePriceNum = (str) => {
    if (typeof str === "number" && Number.isFinite(str) && str > 0) return Math.round(str * 100) / 100;
    const m = String(str || "").match(/([0-9]+(?:\.[0-9]{1,2})?)/);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
  };

  const today = new Date().toISOString().slice(0, 10);
  const snap = {
    date: today,
    discogsLow: discogs.lowestPriceValue || parsePriceNum(discogs.lowestPrice),
    nm: discogs.conditionPrices && discogs.conditionPrices.nearMint ? discogs.conditionPrices.nearMint.value : null,
    vgPlus: discogs.conditionPrices && discogs.conditionPrices.vgPlus ? discogs.conditionPrices.vgPlus.value : null,
    ebay: parsePriceNum(ebay.lowestPrice),
    ebaySold: ebay.soldMedianValue || null,
    amazon: parsePriceNum(amazon.lowestPrice)
  };

  // Combine actual dated past sales from Discogs Sales History & eBay Sold listings
  const discogsPastSales = (discogs.salesHistory && Array.isArray(discogs.salesHistory.sales)) ? discogs.salesHistory.sales : [];
  const ebayPastSales = Array.isArray(ebay.recentSales) ? ebay.recentSales : [];
  const recentSales = [...discogsPastSales, ...ebayPastSales]
    .filter(s => s && Number.isFinite(s.price) && s.price > 0)
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
    .slice(0, 8);

  const mergeHistoricalPoints = (baseList) => {
    const byDate = new Map();
    for (const pt of baseList) {
      if (pt && pt.date) byDate.set(pt.date, { ...pt });
    }
    for (const sale of discogsPastSales) {
      if (!sale.date) continue;
      const cur = byDate.get(sale.date) || { date: sale.date };
      cur.discogsSold = sale.price;
      byDate.set(sale.date, cur);
    }
    for (const sale of ebayPastSales) {
      if (!sale.date) continue;
      const cur = byDate.get(sale.date) || { date: sale.date };
      cur.ebaySold = sale.price;
      byDate.set(sale.date, cur);
    }
    const hasAnyPrice = snap.discogsLow || snap.nm || snap.vgPlus || snap.ebay || snap.ebaySold || snap.amazon;
    if (hasAnyPrice) {
      const cur = byDate.get(today) || { date: today };
      byDate.set(today, { ...cur, ...snap });
    }
    return Array.from(byDate.values())
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .slice(-90);
  };

  const historyKeyRaw = discogs.releaseId
    ? `rel_${discogs.releaseId}`
    : `q_${[artist, title].filter(Boolean).join("_").toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 80)}`;
  let priceHistory = [];
  if (historyKeyRaw && historyKeyRaw !== "q_") {
    try {
      const historyStore = await openScopedBlobStore("endgroove-price-history", {
        reqUrl: req.url,
        injectedStore: injectedHistoryStore,
        storeFactory
      });
      const prev = (await historyStore.get(historyKeyRaw, { type: "json" })) || [];
      const list = Array.isArray(prev) ? prev.filter(pt => pt && pt.date) : [];
      priceHistory = mergeHistoricalPoints(list);
      if (priceHistory.length) {
        await historyStore.setJSON(historyKeyRaw, priceHistory);
      }
    } catch {
      priceHistory = mergeHistoricalPoints([]);
    }
  }

  const camelQuery = encodeURIComponent([artist, title, "vinyl"].filter(Boolean).join(" ").trim());
  const ebaySoldFallbackUrl = (ebay && ebay.soldUrl)
    ? ebay.soldUrl
    : `https://www.ebay.com/sch/i.html?_nkw=${camelQuery}&LH_Sold=1&LH_Complete=1`;
  const discogsReleaseStatsUrl = discogs.releaseId
    ? `https://www.discogs.com/release/${encodeURIComponent(discogs.releaseId)}#release-stats`
    : `https://www.discogs.com/search/?q=${qPlain}&type=release`;
  const historyLinks = {
    discogsReleaseStats: discogsReleaseStatsUrl,
    ebaySold: ebaySoldFallbackUrl,
    discogsSalesHistory: discogsReleaseStatsUrl,
    camelCamelCamel: ebaySoldFallbackUrl
  };

  const pricePayload = {
    ok: true,
    cached: false,
    checkedAt: Date.now(),
    pricedStoresCount,
    totalStoresCount: allStores.length,
    discogs,
    ebay,
    amazon,
    retailers,
    priceHistory,
    recentSales,
    historyLinks
  };
  if (pricedStoresCount > 0) {
    await writeCacheEntry(priceCacheStore, priceCacheKey, pricePayload, {
      ttlMs: CACHE_TTL_MS.PRICES,
      useMemoryL1: !injectedCacheStore && !injectedHistoryStore
    });
  }
  return Response.json(pricePayload);
}

export default async (req) => handlePricesRequest(req);
