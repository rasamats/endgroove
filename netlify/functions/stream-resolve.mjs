// Netlify Function: Resolve direct Spotify & Tidal track/album deep links for autoplay handoff
// Optional env vars:
//   SPOTIFY_CLIENT_ID & SPOTIFY_CLIENT_SECRET (free Spotify Developer app — enables direct Spotify track autoplay ?go=1)
//   TIDAL_CLIENT_ID & TIDAL_CLIENT_SECRET (optional Tidal Developer app — enables direct Tidal track links)

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

let spotifyTokenCache = { token: "", expiresAt: 0 };
let tidalTokenCache = { token: "", expiresAt: 0 };

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS }
  });
}

function normKey(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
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

async function resolveSpotifyAlbum(artist, title, trackTitles = []) {
  const token = await getSpotifyToken();
  if (!token) return { configured: false, albumUrl: "", artistUrl: "", tracks: {} };

  const headers = { Authorization: `Bearer ${token}` };
  const q = encodeURIComponent(`album:${title} artist:${artist}`);
  const searchRes = await fetch(`https://api.spotify.com/v1/search?q=${q}&type=album&limit=3`, { headers });
  if (!searchRes.ok) return { configured: true, albumUrl: "", artistUrl: "", tracks: {} };

  const searchData = await searchRes.json();
  const albumHit = (searchData.albums && searchData.albums.items && searchData.albums.items[0]) || null;
  if (!albumHit || !albumHit.id) {
    return { configured: true, albumUrl: "", artistUrl: "", tracks: {} };
  }

  const albumUrl = `https://open.spotify.com/album/${albumHit.id}`;
  const artistHit = albumHit.artists && albumHit.artists[0];
  const artistUrl = artistHit && artistHit.id ? `https://open.spotify.com/artist/${artistHit.id}` : "";

  const tracksRes = await fetch(`https://api.spotify.com/v1/albums/${albumHit.id}/tracks?limit=50`, { headers });
  const tracksMap = {};
  if (tracksRes.ok) {
    const tData = await tracksRes.json();
    const items = Array.isArray(tData.items) ? tData.items : [];
    for (const wanted of trackTitles) {
      const target = normKey(wanted);
      if (!target) continue;
      const match = items.find((it) => {
        const cand = normKey(it.name);
        return cand === target || cand.includes(target) || target.includes(cand);
      });
      if (match && match.id) {
        // ?go=1 triggers direct track playback inside the Spotify iOS app
        tracksMap[normKey(wanted)] = `https://open.spotify.com/track/${match.id}?go=1`;
      }
    }
  }

  return { configured: true, albumUrl, artistUrl, tracks: tracksMap };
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

async function resolveTidalAlbum(artist, title, trackTitles = []) {
  const token = await getTidalToken();
  if (!token) return { configured: false, albumUrl: "", artistUrl: "", tracks: {} };

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.tidal.v1+json"
  };
  const q = encodeURIComponent(`${artist} ${title}`);
  const res = await fetch(`https://openapi.tidal.com/v2/searchResults/${q}?countryCode=US&include=albums,tracks`, { headers });
  if (!res.ok) return { configured: true, albumUrl: "", artistUrl: "", tracks: {} };
  const data = await res.json();
  const included = Array.isArray(data.included) ? data.included : [];
  const albumHit = included.find((x) => x.type === "albums");
  const trackHits = included.filter((x) => x.type === "tracks");

  const albumUrl = albumHit && albumHit.id ? `https://tidal.com/album/${albumHit.id}/u` : "";
  const tracksMap = {};
  for (const wanted of trackTitles) {
    const target = normKey(wanted);
    if (!target) continue;
    const match = trackHits.find((it) => {
      const cand = normKey(it.attributes && it.attributes.title);
      return cand === target || cand.includes(target) || target.includes(cand);
    });
    if (match && match.id) {
      tracksMap[target] = `https://tidal.com/track/${match.id}/u`;
    }
  }

  return { configured: true, albumUrl, artistUrl: "", tracks: tracksMap };
}

export default async (req) => {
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
    const tracks = Array.isArray(body.tracks) ? body.tracks.slice(0, 40) : [];

    if (!artist || !title) {
      return jsonResponse({ ok: false, error: "Missing artist or title" }, 400);
    }

    if (service === "spotify") {
      const resolved = await resolveSpotifyAlbum(artist, title, tracks);
      return jsonResponse({ ok: true, service: "spotify", ...resolved });
    }
    if (service === "tidal") {
      const resolved = await resolveTidalAlbum(artist, title, tracks);
      return jsonResponse({ ok: true, service: "tidal", ...resolved });
    }

    return jsonResponse({ ok: false, error: "Unsupported streaming service" }, 400);
  } catch (err) {
    return jsonResponse({ ok: false, error: err && err.message ? err.message : "Resolution error" }, 500);
  }
};
