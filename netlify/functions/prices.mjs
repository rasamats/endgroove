import crypto from "node:crypto";
import { openScopedBlobStore } from "./lib/blob-store.mjs";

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

/**
 * Extract the lowest plausible vinyl price (and optional product URL) from store HTML.
 * Supports JSON-LD, OpenGraph price tags, Amazon a-offscreen / a-price-whole,
 * eBay s-item__price, and currency patterns near matching product text.
 */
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
    const offscreenRe = /class="a-offscreen"[^>]*>\s*\$([0-9,]+(?:\.[0-9]{2})?)\s*</gi;
    let m;
    while ((m = offscreenRe.exec(html)) !== null) {
      pushCandidate(m[1], "USD", 3);
    }
    const wholeRe = /class="a-price-whole"[^>]*>([0-9,]+)[^<]*<span[^>]*class="a-price-decimal"[^>]*>\.<\/span><\/span><span[^>]*class="a-price-fraction"[^>]*>([0-9]{2})/gi;
    while ((m = wholeRe.exec(html)) !== null) {
      pushCandidate(`${m[1]}.${m[2]}`, "USD", 3);
    }
  }

  if (store === "ebay") {
    const ebayRe = /class="[^"]*s-item__price[^"]*"[^>]*>(?:<[^>]+>)*\s*\$([0-9,]+(?:\.[0-9]{2})?)/gi;
    let m;
    while ((m = ebayRe.exec(html)) !== null) {
      pushCandidate(m[1], "USD", 3);
    }
  }

  // 2. JSON-LD structured offers
  const jsonLdPriceRe = /"(?:lowPrice|price)"\s*:\s*"?([0-9]+(?:\.[0-9]{1,2})?)"?/gi;
  let jm;
  while ((jm = jsonLdPriceRe.exec(html)) !== null) {
    pushCandidate(jm[1], "USD", 2);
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
  } else if (domain && store === "bandcamp") {
    const bcMatch = html.match(/href="(https:\/\/[a-z0-9-]+\.bandcamp\.com\/album\/[^"?]+)"/i);
    if (bcMatch && bcMatch[1]) productUrl = bcMatch[1];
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
    const [statsRes, suggRes] = await Promise.all([
      fetchWithTimeout(
        `https://api.discogs.com/marketplace/stats/${encodeURIComponent(resolvedReleaseId)}?curr_abbr=USD`,
        { headers }
      ),
      authHeader
        ? fetchWithTimeout(
            `https://api.discogs.com/marketplace/price_suggestions/${encodeURIComponent(resolvedReleaseId)}`,
            { headers }
          ).catch(() => null)
        : Promise.resolve(null)
    ]);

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
        salesHistoryUrl: `https://www.discogs.com/sell/history/${encodeURIComponent(resolvedReleaseId)}`,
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
  const q = [artist, title, "vinyl LP"].filter(Boolean).join(" ").trim();
  const activeUrl = `https://www.ebay.com/sch/176985/i.html?_nkw=${encodeURIComponent(q)}&_sop=15`;
  const soldUrl = `https://www.ebay.com/sch/176985/i.html?_nkw=${encodeURIComponent(q)}&LH_Sold=1&LH_Complete=1`;

  if (!q) {
    return {
      source: "ebay",
      name: "eBay Vinyl",
      live: false,
      lowestPrice: "",
      listingCount: null,
      url: activeUrl,
      soldUrl,
      statusText: "Check active & sold vinyl listings"
    };
  }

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
          limit: "5"
        });
        const res = await fetchWithTimeout(
          `https://api.ebay.com/buy/browse/v1/item_summary/search?${sParams.toString()}`,
          { headers: { Authorization: `Bearer ${tokData.access_token}` } }
        );
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          const items = Array.isArray(data.itemSummaries) ? data.itemSummaries : [];
          const cheapest = items.find(it => it.price && it.price.value);
          const lp = cheapest ? formatMoney(cheapest.price.value, cheapest.price.currency || "USD") : "";
          const total = typeof data.total === "number" ? data.total : items.length;
          if (lp) {
            return {
              source: "ebay",
              name: "eBay Vinyl",
              live: true,
              lowestPrice: lp,
              listingCount: total,
              url: (cheapest && cheapest.itemWebUrl) || activeUrl,
              soldUrl,
              statusText: `From ${lp}${total ? ` · ${total} listings` : ""}`
            };
          }
        }
      }
    } catch {}
  }

  // 2. Public eBay vinyl search HTML fallback so prices are retrieved even without API keys
  try {
    const htmlRes = await fetchWithTimeout(activeUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9"
      }
    }, 3500);
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const parsed = extractPriceFromHtml(html, { title, artist, domain: "www.ebay.com", store: "ebay" });
      if (parsed.formatted) {
        return {
          source: "ebay",
          name: "eBay Vinyl",
          live: true,
          lowestPrice: parsed.formatted,
          listingCount: null,
          url: parsed.productUrl || activeUrl,
          soldUrl,
          statusText: `From ${parsed.formatted} · Active listings`
        };
      }
    }
  } catch {}

  return {
    source: "ebay",
    name: "eBay Vinyl",
    live: false,
    lowestPrice: "",
    listingCount: null,
    url: activeUrl,
    soldUrl,
    statusText: "Check active & sold vinyl listings"
  };
}

async function lookupAmazonOfferings({ artist, title }) {
  const qVinyl = encodeURIComponent([artist, title, "vinyl LP"].filter(Boolean).join(" "));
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
  const q = [artist, title].filter(Boolean).join(" ").trim();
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
      const titleLower = String(title || "").toLowerCase();
      const match = products.find(p => String(p.title || "").toLowerCase().includes(titleLower)) || products[0];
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
  } catch {}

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

export async function handlePricesRequest(req, { historyStore: injectedHistoryStore, storeFactory = null } = {}) {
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

  const qPlain = encodeURIComponent([artist, title].filter(Boolean).join(" "));
  const authHeader = buildDiscogsAuthHeader({
    token: body.token,
    oauthToken: body.oauthToken,
    oauthTokenSecret: body.oauthTokenSecret
  });

  const [discogs, ebay, amazon, ttl, roughTrade, acousticSounds, amoeba, bandcamp] = await Promise.all([
    lookupDiscogsOfferings({ releaseId, artist, title, authHeader }),
    lookupEbayOfferings({ artist, title }),
    lookupAmazonOfferings({ artist, title }),
    lookupShopifyRetailer({
      id: "turntablelab",
      name: "Turntable Lab",
      domain: "www.turntablelab.com",
      searchUrl: `https://www.turntablelab.com/search?q=${qPlain}`,
      fallbackStatus: "Check current stock & price",
      artist,
      title
    }),
    lookupShopifyRetailer({
      id: "roughtrade",
      name: "Rough Trade",
      domain: "www.roughtrade.com",
      searchUrl: `https://www.roughtrade.com/en-us/search?q=${qPlain}`,
      fallbackStatus: "Indie pressings & exclusives",
      artist,
      title
    }),
    lookupHtmlRetailer({
      id: "acousticsounds",
      name: "Acoustic Sounds",
      domain: "store.acousticsounds.com",
      searchUrl: `https://store.acousticsounds.com/index.cfm?get=results&searchtext=${qPlain}`,
      fallbackStatus: "Audiophile & 180g pressings",
      artist,
      title
    }),
    lookupHtmlRetailer({
      id: "amoeba",
      name: "Amoeba Music",
      domain: "www.amoeba.com",
      searchUrl: `https://www.amoeba.com/search/?search_term=${qPlain}&format=vinyl`,
      fallbackStatus: "New & used vinyl catalog",
      artist,
      title
    }),
    lookupBandcampRetailer({
      searchUrl: `https://bandcamp.com/search?q=${qPlain}&item_type=a`,
      artist,
      title
    })
  ]);

  const retailers = [ttl, roughTrade, acousticSounds, amoeba, bandcamp];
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
    amazon: parsePriceNum(amazon.lowestPrice)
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
      const hasAnyPrice = snap.discogsLow || snap.nm || snap.vgPlus || snap.ebay || snap.amazon;
      if (hasAnyPrice) {
        const idxToday = list.findIndex(pt => pt.date === today);
        if (idxToday >= 0) list[idxToday] = { ...list[idxToday], ...snap };
        else list.push(snap);
        list.sort((a, b) => String(a.date).localeCompare(String(b.date)));
        priceHistory = list.slice(-90);
        await historyStore.setJSON(historyKeyRaw, priceHistory);
      } else {
        priceHistory = list.slice(-90);
      }
    } catch {
      if (snap.discogsLow || snap.nm || snap.vgPlus || snap.ebay || snap.amazon) {
        priceHistory = [snap];
      }
    }
  }

  const camelQuery = encodeURIComponent([artist, title, "vinyl"].filter(Boolean).join(" ").trim());
  const historyLinks = {
    discogsSalesHistory: discogs.releaseId
      ? `https://www.discogs.com/sell/history/${encodeURIComponent(discogs.releaseId)}`
      : `https://www.discogs.com/search/?q=${qPlain}&type=release`,
    camelCamelCamel: `https://camelcamelcamel.com/search?sq=${camelQuery}`
  };

  return Response.json({
    ok: true,
    checkedAt: Date.now(),
    pricedStoresCount,
    totalStoresCount: allStores.length,
    discogs,
    ebay,
    amazon,
    retailers,
    priceHistory,
    historyLinks
  });
}

export default async (req) => handlePricesRequest(req);
