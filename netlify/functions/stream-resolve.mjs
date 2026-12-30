import {
  CACHE_TTL_MS,
  hashCacheKey,
  normalizeCacheToken,
  openSharedCacheStore,
  readCacheEntry,
  writeCacheEntry
} from "./lib/cache.mjs";
// Netlify Function: Resolve direct playable track & album links across Apple Music, Spotify, Tidal, and YouTube
// Supports both batch album hydration (`tracks: [...]`) and single-track on-demand resolution (`trackTitle: "..."`)
// Works out-of-the-box with zero API keys via iTunes Search API + Odesli/Songlink + YouTube watch resolution,
// and automatically upgrades to native Spotify / Tidal APIs when optional env vars are configured:
//   SPOTIFY_CLIENT_ID & SPOTIFY_CLIENT_SECRET
//   TIDAL_CLIENT_ID & TIDAL_CLIENT_SECRET

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

const FETCH_UA = "Mozilla/5.0 (compatible; Endgroove/1.0; +https://endgroove.netlify.app)";

let spotifyTokenCache = { token: "", expiresAt: 0 };
let tidalTokenCache = { token: "", expiresAt: 0 };

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS }
  });
}

export function normKey(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function matchesTrackTitle(candidate, wanted) {
  const c = normKey(candidate);
  const w = normKey(wanted);
  if (!c || !w) return false;
  if (c === w) return true;
  if (w.length >= 4 && c.includes(w)) return true;
  if (c.length >= 4 && w.includes(c)) return true;
  return false;
}

export function matchesArtist(candidate, wanted) {
  const c = normKey(candidate);
  const w = normKey(wanted);
  if (!c || !w) return false;
  if (c === w || c.includes(w) || w.includes(c)) return true;
  const stop = new Set(["the", "and", "with", "feat", "featuring", "his", "her", "orchestra", "quartet", "quintet", "trio", "band"]);
  const wTokens = w.split(" ").filter((t) => t.length >= 3 && !stop.has(t));
  const cTokens = new Set(c.split(" ").filter((t) => t.length >= 3 && !stop.has(t)));
  if (!wTokens.length) return false;
  return wTokens.some((t) => cTokens.has(t));
}

export function formatPlayableUrl(service, rawUrl) {
  if (!rawUrl) return "";
  const url = String(rawUrl).trim();
  if (!url) return "";

  if (service === "apple") {
    const clean = url.replace("https://itunes.apple.com", "https://music.apple.com");
    if (clean.includes("autoplay=")) return clean;
    return clean.includes("?") ? `${clean}&autoplay=true` : `${clean}?autoplay=true`;
  }

  if (service === "spotify") {
    const m = url.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/);
    if (m) return `https://open.spotify.com/track/${m[1]}?go=1`;
    if (url.includes("open.spotify.com/track/") && !url.includes("go=1")) {
      return url.includes("?") ? `${url}&go=1` : `${url}?go=1`;
    }
    return url;
  }

  if (service === "tidal") {
    const m = url.match(/tidal\.com\/(?:browse\/)?track\/(\d+)/);
    if (m) return `https://tidal.com/track/${m[1]}/u`;
    return url;
  }

  if (service === "youtube") {
    const watchMatch = url.match(/(?:youtube\.com\/watch\?[^#\s]*v=|youtu\.be\/|music\.youtube\.com\/watch\?[^#\s]*v=)([A-Za-z0-9_-]{11})/);
    if (watchMatch) return `https://www.youtube.com/watch?v=${watchMatch[1]}`;
    return url;
  }

  return url;
}

function makeTimeoutSignal(ms = 8000) {
  return (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function")
    ? AbortSignal.timeout(ms)
    : undefined;
}

async function fetchJsonSafe(url, options = {}) {
  try {
    const res = await fetch(url, {
      signal: options.signal || makeTimeoutSignal(8000),
      ...options,
      headers: {
        "User-Agent": FETCH_UA,
        ...(options.headers || {})
      }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function findItunesTrack(artist, title, trackTitle) {
  const queries = [
    `${artist} ${trackTitle}`.trim(),
    `${artist} ${title} ${trackTitle}`.trim()
  ];
  for (const q of queries) {
    if (!q) continue;
    const data = await fetchJsonSafe(
      `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&limit=10`
    );
    const results = Array.isArray(data && data.results) ? data.results : [];
    const exactAlbumHit = results.find(
      (r) =>
        r.trackViewUrl &&
        matchesTrackTitle(r.trackName, trackTitle) &&
        matchesArtist(r.artistName, artist) &&
        (!title || matchesTrackTitle(r.collectionName, title))
    );
    if (exactAlbumHit) return exactAlbumHit;

    const artistTrackHit = results.find(
      (r) =>
        r.trackViewUrl &&
        matchesTrackTitle(r.trackName, trackTitle) &&
        matchesArtist(r.artistName, artist)
    );
    if (artistTrackHit) return artistTrackHit;
  }
  return null;
}

async function findItunesAlbum(artist, title) {
  const q = `${artist} ${title}`.trim();
  if (!q) return null;
  const data = await fetchJsonSafe(
    `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=album&limit=5`
  );
  const results = Array.isArray(data && data.results) ? data.results : [];
  return (
    results.find(
      (r) =>
        r.collectionId &&
        matchesTrackTitle(r.collectionName, title) &&
        matchesArtist(r.artistName, artist)
    ) ||
    results.find((r) => r.collectionId && matchesArtist(r.artistName, artist)) ||
    null
  );
}

async function lookupOdesli(entityUrl) {
  if (!entityUrl) return null;
  const cleanUrl = String(entityUrl).split("?")[0].replace("https://itunes.apple.com", "https://music.apple.com");
  const data = await fetchJsonSafe(
    `https://api.song.link/v1-alpha.1/links?url=${encodeURIComponent(cleanUrl)}&userCountry=US`
  );
  if (!data || typeof data !== "object" || !data.linksByPlatform) return null;
  return data.linksByPlatform;
}

async function resolveApple(artist, title, trackTitles = [], singleTrackTitle = "") {
  if (singleTrackTitle) {
    const hit = await findItunesTrack(artist, title, singleTrackTitle);
    if (hit && hit.trackViewUrl) {
      const trackUrl = formatPlayableUrl("apple", hit.trackViewUrl);
      const key = normKey(singleTrackTitle);
      return {
        configured: true,
        albumUrl: hit.collectionViewUrl ? String(hit.collectionViewUrl).replace("https://itunes.apple.com", "https://music.apple.com") : "",
        artistUrl: hit.artistViewUrl ? String(hit.artistViewUrl).replace("https://itunes.apple.com", "https://music.apple.com") : "",
        tracks: key ? { [key]: trackUrl } : {},
        missingTracks: [],
        trackUrl,
        found: true
      };
    }
    const key = normKey(singleTrackTitle);
    return {
      configured: true,
      albumUrl: "",
      artistUrl: "",
      tracks: {},
      missingTracks: key ? [key] : [],
      trackUrl: "",
      found: false
    };
  }

  const albumHit = await findItunesAlbum(artist, title);
  const tracksMap = {};
  const missingTracks = [];
  let albumUrl = "";
  let artistUrl = "";

  if (albumHit && albumHit.collectionId) {
    albumUrl = (albumHit.collectionViewUrl || `https://music.apple.com/us/album/${albumHit.collectionId}`).replace(
      "https://itunes.apple.com",
      "https://music.apple.com"
    );
    artistUrl = (albumHit.artistViewUrl || "").replace("https://itunes.apple.com", "https://music.apple.com");
    const lookup = await fetchJsonSafe(`https://itunes.apple.com/lookup?id=${albumHit.collectionId}&entity=song`);
    const songs = Array.isArray(lookup && lookup.results)
      ? lookup.results.filter((r) => r.wrapperType === "track" && r.trackViewUrl)
      : [];
    for (const wanted of trackTitles) {
      const target = normKey(wanted);
      if (!target) continue;
      const match = songs.find((r) => matchesTrackTitle(r.trackName, wanted));
      if (match && match.trackViewUrl) {
        tracksMap[target] = formatPlayableUrl("apple", match.trackViewUrl);
      } else {
        missingTracks.push(target);
      }
    }
  } else {
    for (const wanted of trackTitles) {
      const target = normKey(wanted);
      if (target) missingTracks.push(target);
    }
  }

  return { configured: true, albumUrl, artistUrl, tracks: tracksMap, missingTracks, trackUrl: "", found: Object.keys(tracksMap).length > 0 };
}

async function getSpotifyToken() {
  const clientId = (process.env.SPOTIFY_CLIENT_ID || "").trim();
  const clientSecret = (process.env.SPOTIFY_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) return "";

  if (spotifyTokenCache.token && Date.now() < spotifyTokenCache.expiresAt - 60_000) {
    return spotifyTokenCache.token;
  }

  const creds = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const res = await fetch("https://accounts.spotify.com/api/token", {
      signal: makeTimeoutSignal(8000),
    method: "POST",
    headers: {
      Authorization: `Basic ${creds}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });
  if (!res.ok) return "";
  const data = await res.json();
  if (!data.access_token) return "";
  spotifyTokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000
  };
  return spotifyTokenCache.token;
}

async function resolveSpotifyAlbum(artist, title, trackTitles = [], singleTrackTitle = "") {
  const token = await getSpotifyToken();

  // Keyless fallback via iTunes + Odesli/Songlink when Spotify developer credentials are not configured
  if (!token) {
    if (singleTrackTitle) {
      const key = normKey(singleTrackTitle);
      const itunesHit = await findItunesTrack(artist, title, singleTrackTitle);
      if (itunesHit && itunesHit.trackViewUrl) {
        const platforms = await lookupOdesli(itunesHit.trackViewUrl);
        const spUrl = platforms && platforms.spotify && platforms.spotify.url;
        if (spUrl) {
          const trackUrl = formatPlayableUrl("spotify", spUrl);
          return {
            configured: true,
            via: "odesli",
            albumUrl: "",
            artistUrl: "",
            tracks: key ? { [key]: trackUrl } : {},
            missingTracks: [],
            trackUrl,
            found: true
          };
        }
      }
      return {
        configured: true,
        via: "odesli",
        albumUrl: "",
        artistUrl: "",
        tracks: {},
        missingTracks: key ? [key] : [],
        trackUrl: "",
        found: false
      };
    }

    // Batch album mode without Spotify API keys: resolve direct album URL via Odesli
    const itunesAlbum = await findItunesAlbum(artist, title);
    let albumUrl = "";
    if (itunesAlbum && itunesAlbum.collectionViewUrl) {
      const platforms = await lookupOdesli(itunesAlbum.collectionViewUrl);
      albumUrl = (platforms && platforms.spotify && platforms.spotify.url) || "";
    }
    return { configured: Boolean(albumUrl), via: "odesli", albumUrl, artistUrl: "", tracks: {}, missingTracks: [] };
  }

  const headers = { Authorization: `Bearer ${token}` };

  if (singleTrackTitle) {
    const key = normKey(singleTrackTitle);
    const tq = encodeURIComponent(`track:${singleTrackTitle} artist:${artist}`);
    const tRes = await fetch(`https://api.spotify.com/v1/search?q=${tq}&type=track&limit=5`, { headers, signal: makeTimeoutSignal(8000) });
    if (tRes.ok) {
      const tData = await tRes.json();
      const items = (tData.tracks && tData.tracks.items) || [];
      const match =
        items.find((it) => matchesTrackTitle(it.name, singleTrackTitle) && it.artists && it.artists.some((a) => matchesArtist(a.name, artist))) ||
        items.find((it) => matchesTrackTitle(it.name, singleTrackTitle));
      if (match && match.id) {
        const trackUrl = `https://open.spotify.com/track/${match.id}?go=1`;
        const albumUrl = match.album && match.album.id ? `https://open.spotify.com/album/${match.album.id}` : "";
        return {
          configured: true,
          albumUrl,
          artistUrl: "",
          tracks: key ? { [key]: trackUrl } : {},
          missingTracks: [],
          trackUrl,
          found: true
        };
      }
    }
    return {
      configured: true,
      albumUrl: "",
      artistUrl: "",
      tracks: {},
      missingTracks: key ? [key] : [],
      trackUrl: "",
      found: false
    };
  }

  const q = encodeURIComponent(`album:${title} artist:${artist}`);
  const searchRes = await fetch(`https://api.spotify.com/v1/search?q=${q}&type=album&limit=3`, { headers, signal: makeTimeoutSignal(8000) });
  if (!searchRes.ok) return { configured: true, albumUrl: "", artistUrl: "", tracks: {}, missingTracks: [] };

  const searchData = await searchRes.json();
  const albumHit = (searchData.albums && searchData.albums.items && searchData.albums.items[0]) || null;
  if (!albumHit || !albumHit.id) {
    const missingTracks = trackTitles.map(normKey).filter(Boolean);
    return { configured: true, albumUrl: "", artistUrl: "", tracks: {}, missingTracks };
  }

  const albumUrl = `https://open.spotify.com/album/${albumHit.id}`;
  const artistHit = albumHit.artists && albumHit.artists[0];
  const artistUrl = artistHit && artistHit.id ? `https://open.spotify.com/artist/${artistHit.id}` : "";

  const tracksRes = await fetch(`https://api.spotify.com/v1/albums/${albumHit.id}/tracks?limit=50`, { headers, signal: makeTimeoutSignal(8000) });
  const tracksMap = {};
  const missingTracks = [];
  if (tracksRes.ok) {
    const tData = await tracksRes.json();
    const items = Array.isArray(tData.items) ? tData.items : [];
    for (const wanted of trackTitles) {
      const target = normKey(wanted);
      if (!target) continue;
      const match = items.find((it) => matchesTrackTitle(it.name, wanted));
      if (match && match.id) {
        // ?go=1 triggers direct track playback inside the Spotify iOS app
        tracksMap[target] = `https://open.spotify.com/track/${match.id}?go=1`;
      } else {
        missingTracks.push(target);
      }
    }
  }

  return { configured: true, albumUrl, artistUrl, tracks: tracksMap, missingTracks };
}

async function getTidalToken() {
  const clientId = (process.env.TIDAL_CLIENT_ID || "").trim();
  const clientSecret = (process.env.TIDAL_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) return "";

  if (tidalTokenCache.token && Date.now() < tidalTokenCache.expiresAt - 60_000) {
    return tidalTokenCache.token;
  }

  const creds = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const res = await fetch("https://auth.tidal.com/v1/oauth2/token", {
      signal: makeTimeoutSignal(8000),
    method: "POST",
    headers: {
      Authorization: `Basic ${creds}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });
  if (!res.ok) return "";
  const data = await res.json();
  if (!data.access_token) return "";
  tidalTokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000
  };
  return tidalTokenCache.token;
}

async function resolveTidalAlbum(artist, title, trackTitles = [], singleTrackTitle = "", countryCode = "US") {
  const token = await getTidalToken();

  // Keyless fallback via iTunes + Odesli/Songlink when Tidal developer credentials are not configured
  if (!token) {
    if (singleTrackTitle) {
      const key = normKey(singleTrackTitle);
      const itunesHit = await findItunesTrack(artist, title, singleTrackTitle);
      if (itunesHit && itunesHit.trackViewUrl) {
        const platforms = await lookupOdesli(itunesHit.trackViewUrl);
        const tidalUrl = platforms && platforms.tidal && platforms.tidal.url;
        if (tidalUrl) {
          const trackUrl = formatPlayableUrl("tidal", tidalUrl);
          return {
            configured: true,
            via: "odesli",
            albumUrl: "",
            artistUrl: "",
            tracks: key ? { [key]: trackUrl } : {},
            missingTracks: [],
            trackUrl,
            found: true
          };
        }
      }
      return {
        configured: true,
        via: "odesli",
        albumUrl: "",
        artistUrl: "",
        tracks: {},
        missingTracks: key ? [key] : [],
        trackUrl: "",
        found: false
      };
    }

    const itunesAlbum = await findItunesAlbum(artist, title);
    let albumUrl = "";
    if (itunesAlbum && itunesAlbum.collectionViewUrl) {
      const platforms = await lookupOdesli(itunesAlbum.collectionViewUrl);
      const rawAlbum = (platforms && platforms.tidal && platforms.tidal.url) || "";
      const m = rawAlbum.match(/tidal\.com\/(?:browse\/)?album\/(\d+)/);
      albumUrl = m ? `https://tidal.com/album/${m[1]}/u` : rawAlbum;
    }
    return { configured: Boolean(albumUrl), via: "odesli", albumUrl, artistUrl: "", tracks: {}, missingTracks: [] };
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.tidal.v1+json"
  };
  const searchQuery = singleTrackTitle ? `${artist} ${singleTrackTitle}` : `${artist} ${title}`;
  const q = encodeURIComponent(searchQuery);
  const res = await fetch(`https://openapi.tidal.com/v2/searchResults/${q}?countryCode=${encodeURIComponent(String(countryCode || "US").toUpperCase())}&include=albums,tracks`, { headers, signal: makeTimeoutSignal(8000) });
  if (!res.ok) {
    const key = normKey(singleTrackTitle);
    return {
      configured: true,
      albumUrl: "",
      artistUrl: "",
      tracks: {},
      missingTracks: key ? [key] : [],
      trackUrl: "",
      found: false
    };
  }
  const data = await res.json();
  const included = Array.isArray(data.included) ? data.included : [];
  const albumHit = included.find((x) => x.type === "albums");
  const trackHits = included.filter((x) => x.type === "tracks");

  const albumUrl = albumHit && albumHit.id ? `https://tidal.com/album/${albumHit.id}/u` : "";

  if (singleTrackTitle) {
    const target = normKey(singleTrackTitle);
    const match = trackHits.find((it) => matchesTrackTitle(it.attributes && it.attributes.title, singleTrackTitle));
    if (match && match.id) {
      const trackUrl = `https://tidal.com/track/${match.id}/u`;
      return {
        configured: true,
        albumUrl,
        artistUrl: "",
        tracks: target ? { [target]: trackUrl } : {},
        missingTracks: [],
        trackUrl,
        found: true
      };
    }
    return {
      configured: true,
      albumUrl,
      artistUrl: "",
      tracks: {},
      missingTracks: target ? [target] : [],
      trackUrl: "",
      found: false
    };
  }

  const tracksMap = {};
  const missingTracks = [];
  for (const wanted of trackTitles) {
    const target = normKey(wanted);
    if (!target) continue;
    const match = trackHits.find((it) => matchesTrackTitle(it.attributes && it.attributes.title, wanted));
    if (match && match.id) {
      tracksMap[target] = `https://tidal.com/track/${match.id}/u`;
    } else {
      missingTracks.push(target);
    }
  }

  return { configured: true, albumUrl, artistUrl: "", tracks: tracksMap, missingTracks };
}

async function searchYouTubeDirectVideo(artist, trackTitle) {
  try {
    const q = encodeURIComponent(`${artist} ${trackTitle}`.trim());
    const res = await fetch(`https://www.youtube.com/results?search_query=${q}`, {
      signal: makeTimeoutSignal(8000),
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
        "Cookie": "SOCS=CAESHAgBEhJnd3NfMjAyNDAxMDEtMF9SQzEaAmVuIAEaBgiA_LyaBg"
      }
    });
    if (!res.ok) return "";
    const html = await res.text();
    const regex = /"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"[\s\S]{0,1200}?"title":\{"runs":\[\{"text":"([^"]+)"\}/g;
    let m;
    let fallbackId = "";
    while ((m = regex.exec(html)) !== null) {
      const videoId = m[1];
      const videoTitle = m[2].replace(/\\u0026/g, "&").replace(/\\"/g, '"');
      const titleMatches = matchesTrackTitle(videoTitle, trackTitle) || normKey(videoTitle).includes(normKey(trackTitle));
      const artistMatches = matchesArtist(videoTitle, artist);
      if (titleMatches && artistMatches) {
        return `https://www.youtube.com/watch?v=${videoId}`;
      }
      if (!fallbackId && titleMatches) {
        fallbackId = videoId;
      }
    }
    return fallbackId ? `https://www.youtube.com/watch?v=${fallbackId}` : "";
  } catch {
    return "";
  }
}

async function resolveYouTube(artist, title, trackTitles = [], singleTrackTitle = "") {
  if (singleTrackTitle) {
    const key = normKey(singleTrackTitle);
    // 1. Try iTunes -> Odesli/Songlink for official YouTube / YouTube Music audio link
    const itunesHit = await findItunesTrack(artist, title, singleTrackTitle);
    if (itunesHit && itunesHit.trackViewUrl) {
      const platforms = await lookupOdesli(itunesHit.trackViewUrl);
      const rawYt =
        (platforms && platforms.youtube && platforms.youtube.url) ||
        (platforms && platforms.youtubeMusic && platforms.youtubeMusic.url) ||
        "";
      if (rawYt) {
        const trackUrl = formatPlayableUrl("youtube", rawYt);
        return {
          configured: true,
          via: "odesli",
          albumUrl: "",
          artistUrl: "",
          tracks: key ? { [key]: trackUrl } : {},
          missingTracks: [],
          trackUrl,
          found: true
        };
      }
    }

    // 2. Fallback to direct YouTube watch video lookup (great for vinyl-only/rare cuts)
    const directYt = await searchYouTubeDirectVideo(artist, singleTrackTitle);
    if (directYt) {
      return {
        configured: true,
        via: "youtube-search",
        albumUrl: "",
        artistUrl: "",
        tracks: key ? { [key]: directYt } : {},
        missingTracks: [],
        trackUrl: directYt,
        found: true
      };
    }

    return {
      configured: true,
      albumUrl: "",
      artistUrl: "",
      tracks: {},
      missingTracks: key ? [key] : [],
      trackUrl: "",
      found: false
    };
  }

  // Batch album mode: resolve album playlist/link via Odesli if available
  const itunesAlbum = await findItunesAlbum(artist, title);
  let albumUrl = "";
  if (itunesAlbum && itunesAlbum.collectionViewUrl) {
    const platforms = await lookupOdesli(itunesAlbum.collectionViewUrl);
    albumUrl =
      (platforms && platforms.youtube && platforms.youtube.url) ||
      (platforms && platforms.youtubeMusic && platforms.youtubeMusic.url) ||
      "";
  }
  return { configured: true, albumUrl, artistUrl: "", tracks: {}, missingTracks: [] };
}

export async function handleStreamResolveRequest(req, options = {}) {
  if (req.method === "OPTIONS") {
    return new Response("", { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  }

  try {
    const body = await req.json();
    const service = String(body.service || "").toLowerCase();
    const artist = String(body.artist || "").trim();
    const title = String(body.title || "").trim();
    const trackTitle = String(body.trackTitle || "").trim();
    const tracks = Array.isArray(body.tracks) ? body.tracks.slice(0, 40) : [];

    if (!artist || (!title && !trackTitle)) {
      return jsonResponse({ ok: false, error: "Missing artist or title" }, 400);
    }

    const forceRefresh = Boolean(body.forceRefresh);
    const streamCacheKey = `stream:v1:${hashCacheKey(service, normalizeCacheToken(artist), normalizeCacheToken(title), normalizeCacheToken(trackTitle), tracks.map(normalizeCacheToken).join("|"))}`;
    const cacheStore = await openSharedCacheStore(req.url, options.cacheStore || null);
    if (!forceRefresh && ["apple", "spotify", "tidal", "youtube"].includes(service)) {
      const hit = await readCacheEntry(cacheStore, streamCacheKey, { useMemoryL1: !options.cacheStore });
      if (hit.hit && hit.value && hit.value.ok) {
        return jsonResponse({ ...hit.value, cached: true, cachedAt: hit.cachedAt });
      }
    }

    const resolveAndCache = async (svc, fn) => {
      const resolved = await fn();
      const payload = { ok: true, service: svc, ...resolved };
      const hasUsefulLink = Boolean(resolved && (resolved.albumUrl || resolved.trackUrl || Object.keys(resolved.tracks || {}).length > 0));
      if (hasUsefulLink) {
        await writeCacheEntry(cacheStore, streamCacheKey, payload, { ttlMs: CACHE_TTL_MS.STREAM, useMemoryL1: !options.cacheStore });
      }
      return jsonResponse({ ...payload, cached: false });
    };

    if (service === "apple") return await resolveAndCache("apple", () => resolveApple(artist, title, tracks, trackTitle));
    if (service === "spotify") return await resolveAndCache("spotify", () => resolveSpotifyAlbum(artist, title, tracks, trackTitle));
    if (service === "tidal") return await resolveAndCache("tidal", () => resolveTidalAlbum(artist, title, tracks, trackTitle, body?.countryCode || "US"));
    if (service === "youtube") return await resolveAndCache("youtube", () => resolveYouTube(artist, title, tracks, trackTitle));

    return jsonResponse({ ok: false, error: "Unsupported streaming service" }, 400);
  } catch (err) {
    return jsonResponse({ ok: false, error: err && err.message ? err.message : "Resolution error" }, 500);
  }
};

export default async (req) => handleStreamResolveRequest(req);
