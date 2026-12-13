import crypto from "node:crypto";

const USER_AGENT = "EndgrooveApp/1.0 (+https://endgroove.netlify.app)";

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

export default async (req) => {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!geminiKey) {
    return Response.json(
      { ok: false, needsApiKey: true, error: "GEMINI_API_KEY is not configured in Netlify Environment Variables." },
      { status: 501 }
    );
  }

  let body;
  try {
    body = await req.json();
  } catch (e) {
    return Response.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const { imageBase64, mimeType = "image/jpeg", scanMode = "cover", language = "en", token, oauthToken, oauthTokenSecret } = body || {};
  if (!imageBase64) {
    return Response.json({ ok: false, error: "Missing photo data" }, { status: 400 });
  }

  const prompt = `You are Endgroove, an expert vinyl record archivist and discographer.
Analyze this photograph of a vinyl record (${scanMode === "pressing" ? "center label or deadwax/runout matrix" : "album sleeve or cover art"}).
Identify the exact album and pressing details if visible.
Write all descriptive prose fields (tagline, story, historicalImportance, titleOrigin, genreInfluence, recordingNotes, bestPressings notes, ratings notes, pressing notes, similarAlbums reasons) in the user's language: "${language}".
Keep artist name, album title, track titles, and catalog numbers in their canonical original form.

Return ONLY valid JSON with this exact schema (no markdown fences):
{
  "artist": "string",
  "title": "string",
  "year": "YYYY",
  "label": "string",
  "catalogNo": "string",
  "genre": "string",
  "tagline": "1 crisp sentence",
  "story": "2-3 rich sentences on how the album was made",
  "historicalImportance": "1-2 sentences",
  "titleOrigin": "1-2 sentences",
  "genreInfluence": "1-2 sentences",
  "recordingNotes": "1-2 sentences on studio, gear, producer, engineers",
  "personnel": [{"name": "string", "role": "string", "note": "string"}],
  "tracks": [{"side": "A1", "title": "string", "duration": "0:00"}],
  "bestPressings": [{"name": "string", "note": "string"}],
  "ratings": {
    "historic": {"score": "9.0/10", "note": "string"},
    "audiophile": {"score": "8.8/10", "note": "string"}
  },
  "pressing": {
    "editionName": "string",
    "runoutMatrix": "string",
    "plants": "string",
    "hallmarks": "string",
    "marketRange": "string",
    "versionsCount": "Vinyl LP"
  },
  "similarAlbums": [{"artist": "string", "title": "string", "year": "YYYY", "reason": "string"}]
}`;

  try {
    const gemRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mimeType, data: imageBase64 } }
            ]
          }],
          generationConfig: {
            response_mime_type: "application/json",
            temperature: 0.2
          }
        })
      }
    );

    const gemData = await gemRes.json().catch(() => ({}));
    if (!gemRes.ok) {
      return Response.json(
        { ok: false, error: (gemData.error && gemData.error.message) || `Vision API error (${gemRes.status})` },
        { status: 502 }
      );
    }

    const rawText = gemData.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
    const info = JSON.parse(cleaned);

    if (!info || !info.title || !info.artist) {
      return Response.json({ ok: false, error: "Could not recognize a vinyl album in this photo." }, { status: 422 });
    }

    // Enrich with real Discogs Release ID & URLs
    let discogsHit = null;
    try {
      const dHeaders = { "User-Agent": USER_AGENT, "Accept": "application/vnd.discogs.v2.discogs+json" };
      const auth = buildDiscogsAuth({ token, oauthToken, oauthTokenSecret });
      if (auth) dHeaders["Authorization"] = auth;
      const q = `${info.artist} ${info.title}`;
      const dRes = await fetch(
        `https://api.discogs.com/database/search?q=${encodeURIComponent(q)}&type=release&format=vinyl&per_page=3`,
        { headers: dHeaders }
      );
      if (dRes.ok) {
        const dData = await dRes.json();
        discogsHit = (dData.results && dData.results[0]) || null;
      }
    } catch (e) {
      // Non-fatal
    }

    // Enrich with real direct Apple Music album & artist URLs
    let appleAlbumUrl = null;
    let appleArtistUrl = null;
    let appleAlbumId = null;
    let appleArtistId = null;
    let itunesCover = null;
    try {
      const itRes = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(`${info.artist} ${info.title}`)}&entity=album&limit=3`
      );
      if (itRes.ok) {
        const itData = await itRes.json();
        const hit = (itData.results && itData.results[0]) || null;
        if (hit) {
          appleAlbumUrl = hit.collectionViewUrl || null;
          appleArtistUrl = hit.artistViewUrl || null;
          appleAlbumId = hit.collectionId ? String(hit.collectionId) : null;
          appleArtistId = hit.artistId ? String(hit.artistId) : null;
          itunesCover = hit.artworkUrl100 ? hit.artworkUrl100.replace("100x100", "600x600") : null;
        }
      }
    } catch (e) {
      // Non-fatal
    }

    const relId = discogsHit && discogsHit.id ? String(discogsHit.id) : "";
    const masterId = discogsHit && discogsHit.master_id ? String(discogsHit.master_id) : "";
    const id = relId ? `discogs-${relId}` : `scan-${Date.now()}`;
    const cover = (discogsHit && discogsHit.cover_image && !discogsHit.cover_image.includes("spacer.gif"))
      ? discogsHit.cover_image
      : (itunesCover || "");

    const album = {
      id,
      title: info.title,
      artist: info.artist,
      year: String(info.year || (discogsHit && discogsHit.year) || "Unknown"),
      label: info.label || (discogsHit && Array.isArray(discogsHit.label) ? discogsHit.label[0] : "Vinyl LP"),
      catalogNo: info.catalogNo || (discogsHit && discogsHit.catno) || (relId ? `r${relId}` : "LP"),
      genre: info.genre || "Vinyl",
      cover,
      accent: "#f59e0b",
      tagline: info.tagline || `${info.artist} (${info.year || ""})`,
      story: info.story || "",
      historicalImportance: info.historicalImportance || "",
      titleOrigin: info.titleOrigin || "",
      genreInfluence: info.genreInfluence || "",
      recordingNotes: info.recordingNotes || "",
      personnel: Array.isArray(info.personnel) && info.personnel.length ? info.personnel : [{ name: info.artist, role: "Artist", note: "Primary credit" }],
      tracks: Array.isArray(info.tracks) ? info.tracks : [],
      bestPressings: (Array.isArray(info.bestPressings) ? info.bestPressings : []).map(bp => ({
        name: bp.name || "Original Pressing",
        note: bp.note || "",
        discogsUrl: relId ? `https://www.discogs.com/release/${relId}` : `https://www.discogs.com/search/?q=${encodeURIComponent(`${info.artist} ${info.title} ${bp.name || ""}`)}&type=release`
      })),
      ratings: {
        historic: (info.ratings && info.ratings.historic) || { score: "—", note: "" },
        audiophile: (info.ratings && info.ratings.audiophile) || { score: "—", note: "" }
      },
      pressing: {
        editionName: (info.pressing && info.pressing.editionName) || `${info.year || ""} ${info.label || "Vinyl LP"}`.trim(),
        runoutMatrix: (info.pressing && info.pressing.runoutMatrix) || info.catalogNo || "—",
        plants: (info.pressing && info.pressing.plants) || info.label || "—",
        hallmarks: (info.pressing && info.pressing.hallmarks) || "Vinyl LP",
        marketRange: (info.pressing && info.pressing.marketRange) || "Tap Marketplace below for live pricing",
        versionsCount: (info.pressing && info.pressing.versionsCount) || (relId ? `Release #${relId} on Discogs` : "Vinyl LP")
      },
      similarAlbums: Array.isArray(info.similarAlbums) ? info.similarAlbums : [],
      discogs: {
        masterUrl: masterId ? `https://www.discogs.com/master/${masterId}` : (relId ? `https://www.discogs.com/release/${relId}` : `https://www.discogs.com/search/?q=${encodeURIComponent(`${info.artist} ${info.title}`)}&type=master`),
        releaseUrl: relId ? `https://www.discogs.com/release/${relId}` : `https://www.discogs.com/search/?q=${encodeURIComponent(`${info.artist} ${info.title}`)}&type=release`,
        marketplaceUrl: relId ? `https://www.discogs.com/sell/release/${relId}?ev=rb` : `https://www.discogs.com/sell/list?q=${encodeURIComponent(`${info.artist} ${info.title}`)}&format=Vinyl`,
        releaseId: relId,
        releaseLabel: relId ? `${info.label || "Discogs"} ${info.catalogNo || ""} [r${relId}]`.trim() : `${info.artist} — ${info.title}`
      },
      appleMusic: {
        albumId: appleAlbumId,
        artistId: appleArtistId,
        albumUrl: appleAlbumUrl,
        artistUrl: appleArtistUrl
      },
      isDiscogsImport: true
    };

    return Response.json({ ok: true, album });
  } catch (err) {
    return Response.json({ ok: false, error: err.message || "Photo recognition failed" }, { status: 500 });
  }
};
