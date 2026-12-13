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

function parseScore(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const m = v.match(/(\d+(?:\.\d+)?)/);
    if (m) return parseFloat(m[1]);
  }
  return 8.5;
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

  const {
    action = "identify",
    imageBase64,
    mimeType = "image/jpeg",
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
    oauthTokenSecret
  } = body || {};

  const isStoryOnly = action === "story";
  if (!isStoryOnly && !imageBase64) {
    return Response.json({ ok: false, error: "Missing photo data" }, { status: 400 });
  }
  if (isStoryOnly && (!reqArtist || !reqTitle)) {
    return Response.json({ ok: false, error: "Missing artist or title" }, { status: 400 });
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
    "historic": {"score": 9.0, "note": "string"},
    "audiophile": {"score": 8.8, "note": "string"}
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

  const prompt = isStoryOnly
    ? `You are Endgroove, an expert vinyl record archivist and discographer.
Write the rich vinyl liner-notes story, recording craft, pressing guide, ratings, and recommendations for:
Artist: "${reqArtist}"
Album: "${reqTitle}"
Year: "${reqYear || ""}"
Label: "${reqLabel || ""}"
Catalog #: "${reqCatalogNo || ""}"
Write all descriptive prose fields in the user's language: "${language}".
Keep artist name, album title, track titles, and catalog numbers in their canonical original form.
${schemaSpec}`
    : `You are Endgroove, an expert vinyl record archivist and discographer.
Analyze this photograph of a vinyl record (${scanMode === "pressing" ? "center label or deadwax/runout matrix" : (scanMode === "barcode" ? "printed UPC/EAN barcode and nearby sleeve markings" : "album sleeve or cover art")}).
Identify the exact album and pressing details if visible.
Write all descriptive prose fields in the user's language: "${language}".
Keep artist name, album title, track titles, and catalog numbers in their canonical original form.
${schemaSpec}`;

  const parts = [{ text: prompt }];
  if (!isStoryOnly) {
    parts.push({ inline_data: { mime_type: mimeType, data: imageBase64 } });
  }

  try {
    const gemRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            response_mime_type: "application/json",
            temperature: 0.25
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

    const finalArtist = (info && info.artist) || reqArtist;
    const finalTitle = (info && info.title) || reqTitle;
    if (!finalTitle || !finalArtist) {
      return Response.json({ ok: false, error: "Could not recognize a vinyl album." }, { status: 422 });
    }

    // Enrich with Discogs Release ID & URLs (skip search if releaseId already provided)
    let discogsHit = null;
    if (!reqReleaseId) {
      try {
        const dHeaders = { "User-Agent": USER_AGENT, "Accept": "application/vnd.discogs.v2.discogs+json" };
        const auth = buildDiscogsAuth({ token, oauthToken, oauthTokenSecret });
        if (auth) dHeaders["Authorization"] = auth;
        const dRes = await fetch(
          `https://api.discogs.com/database/search?q=${encodeURIComponent(`${finalArtist} ${finalTitle}`)}&type=release&format=vinyl&per_page=3`,
          { headers: dHeaders }
        );
        if (dRes.ok) {
          const dData = await dRes.json();
          discogsHit = (dData.results && dData.results[0]) || null;
        }
      } catch (e) {}
    }

    // Enrich with direct Apple Music URLs
    let appleAlbumUrl = null;
    let appleArtistUrl = null;
    let appleAlbumId = null;
    let appleArtistId = null;
    let itunesCover = null;
    try {
      const itRes = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(`${finalArtist} ${finalTitle}`)}&entity=album&limit=3`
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
    } catch (e) {}

    const relId = reqReleaseId ? String(reqReleaseId) : (discogsHit && discogsHit.id ? String(discogsHit.id) : "");
    const masterId = discogsHit && discogsHit.master_id ? String(discogsHit.master_id) : "";
    const id = relId ? `discogs-${relId}` : `scan-${Date.now()}`;
    const cover = (discogsHit && discogsHit.cover_image && !discogsHit.cover_image.includes("spacer.gif"))
      ? discogsHit.cover_image
      : (itunesCover || "");

    const storyArr = Array.isArray(info.story)
      ? info.story.filter(Boolean)
      : (typeof info.story === "string" && info.story.trim() ? [info.story.trim()] : []);

    const hallmarksArr = info.pressing && Array.isArray(info.pressing.hallmarks)
      ? info.pressing.hallmarks.filter(Boolean)
      : (info.pressing && typeof info.pressing.hallmarks === "string" ? [info.pressing.hallmarks] : ["Check matrix/runout and label text to confirm pressing."]);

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
        albumId: appleAlbumId,
        artistId: appleArtistId,
        albumUrl: appleAlbumUrl,
        artistUrl: appleArtistUrl
      },
      isDiscogsImport: true,
      storyLoaded: true,
      storyLang: language
    };

    return Response.json({ ok: true, album });
  } catch (err) {
    return Response.json({ ok: false, error: err.message || "Story generation failed" }, { status: 500 });
  }
};
