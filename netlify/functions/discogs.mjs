import crypto from "node:crypto";

const USER_AGENT = "EndgrooveApp/1.0 (+https://endgroove.netlify.app)";

function buildAuthHeader({ token, oauthToken, oauthTokenSecret }) {
  const consumerKey = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
  const consumerSecret = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();

  if (oauthToken && oauthTokenSecret && consumerKey && consumerSecret) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const timestamp = String(Math.floor(Date.now() / 1000));
    return `OAuth oauth_consumer_key="${consumerKey}", oauth_nonce="${nonce}", oauth_token="${oauthToken}", oauth_signature="${consumerSecret}&${oauthTokenSecret}", oauth_signature_method="PLAINTEXT", oauth_timestamp="${timestamp}"`;
  }
  if (token) {
    return `Discogs token=${String(token).trim()}`;
  }
  return "";
}

export default async (req) => {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  let body;
  try {
    body = await req.json();
  } catch (e) {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const {
    action,
    token,
    oauthToken,
    oauthTokenSecret,
    username,
    releaseId,
    instanceId,
    folderId = 1,
    page = 1,
    perPage = 100
  } = body || {};

  const authHeader = buildAuthHeader({ token, oauthToken, oauthTokenSecret });
  const headers = {
    "User-Agent": USER_AGENT,
    "Accept": "application/vnd.discogs.v2.discogs+json"
  };
  if (authHeader) {
    headers["Authorization"] = authHeader;
  }

  try {
    if (action === "identity") {
      if (!authHeader) return Response.json({ error: "Missing Discogs credentials" }, { status: 400 });
      const res = await fetch("https://api.discogs.com/oauth/identity", { headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return Response.json({ error: data.message || `Invalid Discogs credentials (${res.status})` }, { status: res.status });
      }
      return Response.json({
        ok: true,
        username: data.username,
        id: data.id,
        resourceUrl: data.resource_url
      });
    }

    if (action === "add") {
      if (!authHeader || !username || !releaseId) {
        return Response.json({ error: "Missing Discogs auth, username, or releaseId" }, { status: 400 });
      }
      const u = encodeURIComponent(username);
      const fid = Number(folderId) || 1;
      const rid = encodeURIComponent(String(releaseId));
      const res = await fetch(
        `https://api.discogs.com/users/${u}/collection/folders/${fid}/releases/${rid}`,
        { method: "POST", headers }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return Response.json({ error: data.message || `Discogs add failed (${res.status})` }, { status: res.status });
      }
      return Response.json({
        ok: true,
        instanceId: data.instance_id,
        resourceUrl: data.resource_url
      });
    }

    if (action === "remove") {
      if (!authHeader || !username || !releaseId || !instanceId) {
        return Response.json({ error: "Missing Discogs auth, username, releaseId, or instanceId" }, { status: 400 });
      }
      const u = encodeURIComponent(username);
      const fid = Number(folderId) || 1;
      const rid = encodeURIComponent(String(releaseId));
      const iid = encodeURIComponent(String(instanceId));
      const res = await fetch(
        `https://api.discogs.com/users/${u}/collection/folders/${fid}/releases/${rid}/instances/${iid}`,
        { method: "DELETE", headers }
      );
      if (!res.ok && res.status !== 204) {
        const data = await res.json().catch(() => ({}));
        return Response.json({ error: data.message || `Discogs remove failed (${res.status})` }, { status: res.status });
      }
      return Response.json({ ok: true });
    }

    if (action === "import") {
      if (!username) {
        return Response.json({ error: "Missing Discogs username" }, { status: 400 });
      }
      const u = encodeURIComponent(username);
      const p = Math.max(1, Number(page) || 1);
      const pp = Math.min(100, Math.max(1, Number(perPage) || 100));
      const res = await fetch(
        `https://api.discogs.com/users/${u}/collection/folders/0/releases?per_page=${pp}&page=${p}&sort=added&sort_order=desc`,
        { headers }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = (res.status === 401 || res.status === 403)
          ? "Collection is private—sign in with Discogs to import."
          : (res.status === 404 ? `Discogs user "${username}" not found.` : (data.message || `Discogs import failed (${res.status})`));
        return Response.json({ error: msg }, { status: res.status });
      }
      return Response.json({
        ok: true,
        pagination: data.pagination,
        releases: data.releases || []
      });
    }

    if (action === "search") {
      const q = String(body.query || "").trim();
      if (!q) return Response.json({ error: "Missing search query" }, { status: 400 });
      const searchHeaders = { ...headers };
      if (!searchHeaders["Authorization"]) {
        const ck = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
        const cs = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();
        if (ck && cs) searchHeaders["Authorization"] = `Discogs key=${ck}, secret=${cs}`;
      }
      const res = await fetch(
        `https://api.discogs.com/database/search?q=${encodeURIComponent(q)}&type=release&format=vinyl&per_page=8`,
        { headers: searchHeaders }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return Response.json({ error: data.message || `Discogs search failed (${res.status})` }, { status: res.status });
      }
      const results = (data.results || []).map(r => {
        const fullTitle = String(r.title || "");
        const parts = fullTitle.split(" - ");
        const artist = parts.length > 1 ? parts[0].trim() : "Unknown Artist";
        const title = parts.length > 1 ? parts.slice(1).join(" - ").trim() : fullTitle;
        return {
          id: `discogs-${r.id}`,
          releaseId: String(r.id || ""),
          masterId: r.master_id ? String(r.master_id) : "",
          artist,
          title,
          year: r.year ? String(r.year) : "Unknown",
          label: Array.isArray(r.label) && r.label[0] ? r.label[0] : "Vinyl LP",
          catno: r.catno && r.catno !== "none" ? r.catno : "",
          format: Array.isArray(r.format) ? r.format.join(", ") : "Vinyl, LP",
          genre: Array.isArray(r.genre) ? r.genre.slice(0, 2).join(" · ") : "Vinyl",
          cover: r.cover_image && !r.cover_image.includes("spacer.gif") ? r.cover_image : (r.thumb || "")
        };
      });
      return Response.json({ ok: true, results });
    }

    if (action === "release") {
      if (!releaseId) return Response.json({ error: "Missing releaseId" }, { status: 400 });
      const relHeaders = { ...headers };
      if (!relHeaders["Authorization"]) {
        const ck = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
        const cs = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();
        if (ck && cs) relHeaders["Authorization"] = `Discogs key=${ck}, secret=${cs}`;
      }
      const res = await fetch(
        `https://api.discogs.com/releases/${encodeURIComponent(String(releaseId))}`,
        { headers: relHeaders }
      );
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        return Response.json({ error: d.message || `Discogs release lookup failed (${res.status})` }, { status: res.status });
      }
      return Response.json({
        ok: true,
        release: {
          tracks: (d.tracklist || []).filter(tr => tr.type_ !== "heading").map((tr, i) => ({
            side: tr.position || String(i + 1),
            title: tr.title || "Track",
            length: tr.duration || ""
          })),
          personnel: (d.extraartists || []).slice(0, 14).map(p => ({
            name: String(p.name || "").replace(/\s*\(\d+\)$/, ""),
            role: p.role || "Credit",
            note: p.tracks ? `Tracks: ${p.tracks}` : "Credited on Discogs release"
          })),
          country: d.country || "",
          released: d.released_formatted || d.released || (d.year ? String(d.year) : ""),
          notes: d.notes || "",
          identifiers: (d.identifiers || []).filter(id => id.value).slice(0, 6).map(id => `${id.type}: ${id.value}`),
          lowestPrice: d.lowest_price != null ? `$${Number(d.lowest_price).toFixed(2)}` : "",
          numForSale: d.num_for_sale || 0,
          communityRating: d.community && d.community.rating ? d.community.rating.average : null
        }
      });
    }

    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    return Response.json({ error: err.message || "Discogs proxy error" }, { status: 502 });
  }
};
