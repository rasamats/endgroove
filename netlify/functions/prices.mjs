import crypto from "node:crypto";

const USER_AGENT = "EndgrooveApp/1.0 (+https://endgroove.netlify.app)";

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

async function fetchWithTimeout(url, options = {}, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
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
    const statsRes = await fetchWithTimeout(
      `https://api.discogs.com/marketplace/stats/${encodeURIComponent(resolvedReleaseId)}?curr_abbr=USD`,
      { headers }
    );
    if (statsRes.ok) {
      const stats = await statsRes.json().catch(() => ({}));
      const lp = stats.lowest_price && stats.lowest_price.value != null
        ? formatMoney(stats.lowest_price.value, stats.lowest_price.currency || "USD")
        : "";
      const count = typeof stats.num_for_sale === "number" ? stats.num_for_sale : null;
      return {
        source: "discogs",
        name: "Discogs Marketplace",
        releaseId: resolvedReleaseId,
        live: Boolean(lp || count !== null),
        lowestPrice: lp,
        numForSale: count,
        currency: (stats.lowest_price && stats.lowest_price.currency) || "USD",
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

  const clientId = (process.env.EBAY_CLIENT_ID || "").trim();
  const clientSecret = (process.env.EBAY_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret || !q) {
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
        return {
          source: "ebay",
          name: "eBay Vinyl",
          live: Boolean(lp),
          lowestPrice: lp,
          listingCount: total,
          url: (cheapest && cheapest.itemWebUrl) || activeUrl,
          soldUrl,
          statusText: lp ? `From ${lp}${total ? ` · ${total} listings` : ""}` : "Check active & sold listings"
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

async function lookupShopifyRetailer({ id, name, domain, searchUrl, artist, title }) {
  const q = [artist, title].filter(Boolean).join(" ").trim();
  if (!q) {
    return { id, name, live: false, price: "", url: searchUrl, statusText: "Search vinyl stock" };
  }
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
  return { id, name, live: false, price: "", url: searchUrl, statusText: "Check current stock & price" };
}

export async function handlePricesRequest(req) {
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

  const qVinyl = encodeURIComponent([artist, title, "vinyl LP"].filter(Boolean).join(" "));
  const qPlain = encodeURIComponent([artist, title].filter(Boolean).join(" "));
  const authHeader = buildDiscogsAuthHeader({
    token: body.token,
    oauthToken: body.oauthToken,
    oauthTokenSecret: body.oauthTokenSecret
  });

  const [discogs, ebay, ttl] = await Promise.all([
    lookupDiscogsOfferings({ releaseId, artist, title, authHeader }),
    lookupEbayOfferings({ artist, title }),
    lookupShopifyRetailer({
      id: "turntablelab",
      name: "Turntable Lab",
      domain: "www.turntablelab.com",
      searchUrl: `https://www.turntablelab.com/search?q=${qPlain}`,
      artist,
      title
    })
  ]);

  const amazon = {
    source: "amazon",
    name: "Amazon Vinyl",
    live: false,
    lowestPrice: "",
    url: `https://www.amazon.com/s?k=${qVinyl}&i=popular`,
    statusText: "Check new & third-party vinyl prices"
  };

  const retailers = [
    ttl,
    {
      id: "roughtrade",
      name: "Rough Trade",
      live: false,
      price: "",
      url: `https://www.roughtrade.com/en-us/search?q=${qPlain}`,
      statusText: "Indie pressings & exclusives"
    },
    {
      id: "acousticsounds",
      name: "Acoustic Sounds",
      live: false,
      price: "",
      url: `https://store.acousticsounds.com/index.cfm?get=results&searchtext=${qPlain}`,
      statusText: "Audiophile & 180g pressings"
    },
    {
      id: "amoeba",
      name: "Amoeba Music",
      live: false,
      price: "",
      url: `https://www.amoeba.com/search/?search_term=${qPlain}&format=vinyl`,
      statusText: "New & used vinyl catalog"
    },
    {
      id: "bandcamp",
      name: "Bandcamp",
      live: false,
      price: "",
      url: `https://bandcamp.com/search?q=${qPlain}&item_type=a`,
      statusText: "Direct from artist & label"
    }
  ];

  return Response.json({
    ok: true,
    checkedAt: Date.now(),
    discogs,
    ebay,
    amazon,
    retailers
  });
}

export default async (req) => handlePricesRequest(req);
