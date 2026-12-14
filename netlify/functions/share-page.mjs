import { openScopedBlobStore } from "./lib/blob-store.mjs";

function escapeHtml(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getSafePublicOrigin(req) {
  const url = new URL(req.url);
  const proto = (req.headers.get("x-forwarded-proto") || url.protocol.replace(":", "") || "https").split(",")[0].trim();
  const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || url.host || "endgroove.netlify.app").split(",")[0].trim();
  return `${proto === "http" && !/^localhost|^127\./i.test(host) ? "https" : proto}://${host}`;
}

function extractShareId(req) {
  const url = new URL(req.url);
  const fromQuery = String(url.searchParams.get("id") || "").trim();
  if (fromQuery) {
    return fromQuery.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
  }
  const m = url.pathname.match(/\/s\/([a-zA-Z0-9_-]{4,32})\/?$/);
  return m ? m[1] : "";
}

export async function handleSharePageRequest(req, { feedStore: injectedFeedStore, storeFactory = null } = {}) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const url = new URL(req.url);
  const origin = getSafePublicOrigin(req);
  const shareId = extractShareId(req);
  const format = String(url.searchParams.get("format") || "").toLowerCase();

  if (!shareId || shareId.length < 4) {
    return Response.redirect(`${origin}/`, 302);
  }

  const feedStore = await openScopedBlobStore("endgroove-social-feed", {
    reqUrl: req.url,
    injectedStore: injectedFeedStore,
    storeFactory
  });
  const record = await feedStore.get(`album_share:${shareId}`, { type: "json" });

  // Optional raw image mode so embedded data:image/* covers can serve as og:image for Facebook & X
  if (format === "image") {
    const rawCover = String(record?.album?.cover || "").trim();
    const m = rawCover.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
    if (m) {
      const mime = m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase();
      const buf = Buffer.from(m[2], "base64");
      return new Response(buf, {
        status: 200,
        headers: {
          "Content-Type": mime,
          "Cache-Control": "public, max-age=86400"
        }
      });
    }
    if (/^https?:\/\//i.test(rawCover)) {
      return Response.redirect(rawCover, 302);
    }
    return Response.redirect(`${origin}/icon-512.png`, 302);
  }

  const targetAppUrl = `${origin}/?share=${encodeURIComponent(shareId)}`;
  const shareCanonicalUrl = `${origin}/s/${encodeURIComponent(shareId)}`;

  if (!record || !record.album) {
    const fallbackHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Endgroove — Vinyl Liner Notes</title>
  <meta property="og:title" content="Endgroove — Vinyl Liner Notes" />
  <meta property="og:description" content="Open this vinyl record in Endgroove for full liner notes, artwork, tracklist, and pressing details." />
  <meta property="og:image" content="${escapeHtml(origin)}/icon-512.png" />
  <meta http-equiv="refresh" content="0;url=${escapeHtml(targetAppUrl)}" />
</head>
<body style="background:#09090b;color:#f4f4f5;font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">
  <div>
    <h1 style="font-size:20px;margin:0 0 8px;">Opening in Endgroove…</h1>
    <p style="font-size:14px;color:#a1a1aa;margin:0 0 16px;">If the app does not open automatically, tap below.</p>
    <a href="${escapeHtml(targetAppUrl)}" style="display:inline-block;padding:12px 20px;border-radius:12px;background:#f59e0b;color:#09090b;font-weight:700;text-decoration:none;">Open in Endgroove</a>
  </div>
  <script>window.location.replace(${JSON.stringify(targetAppUrl)});</script>
</body>
</html>`;
    return new Response(fallbackHtml, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache"
      }
    });
  }

  const alb = record.album;
  const titleStr = `${alb.title || "Vinyl Record"} — ${alb.artist || "Unknown Artist"}${alb.year && alb.year !== "Unknown" ? ` (${alb.year})` : ""}`;
  const metaBits = [];
  if (record.sharedBy) metaBits.push(`Shared by ${record.sharedBy}`);
  if (record.rating >= 1 && record.rating <= 5) metaBits.push(`Rated ${record.rating}/5`);
  if (record.note) metaBits.push(`"${record.note}"`);
  const storySnippet = alb.tagline || (Array.isArray(alb.story) && alb.story[0]) || "Explore the full vinyl story, artwork, tracklist, credits, and pressings on Endgroove.";
  const description = (metaBits.length ? `${metaBits.join(" · ")} — ${storySnippet}` : storySnippet).slice(0, 260);

  const rawCover = String(alb.cover || "").trim();
  let ogImage = `${origin}/icon-512.png`;
  if (/^https?:\/\//i.test(rawCover)) {
    ogImage = rawCover;
  } else if (/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(rawCover)) {
    ogImage = `${origin}/s/${encodeURIComponent(shareId)}?format=image`;
  }

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(titleStr)} · Endgroove</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <link rel="canonical" href="${escapeHtml(shareCanonicalUrl)}" />
  <meta property="og:type" content="music.album" />
  <meta property="og:site_name" content="Endgroove" />
  <meta property="og:url" content="${escapeHtml(shareCanonicalUrl)}" />
  <meta property="og:title" content="${escapeHtml(titleStr)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:image" content="${escapeHtml(ogImage)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(titleStr)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <meta name="twitter:image" content="${escapeHtml(ogImage)}" />
  <noscript><meta http-equiv="refresh" content="0;url=${escapeHtml(targetAppUrl)}" /></noscript>
</head>
<body style="background:#09090b;color:#f4f4f5;font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">
  <main style="max-width:360px;width:100%;">
    <img src="${escapeHtml(ogImage)}" alt="${escapeHtml(alb.title || "Album Cover")}" style="width:180px;height:180px;object-fit:cover;border-radius:18px;border:1px solid #27272a;margin:0 auto 16px;display:block;" />
    <p style="font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#f59e0b;font-weight:700;margin:0 0 6px;">Endgroove Vinyl Companion</p>
    <h1 style="font-size:20px;line-height:1.25;margin:0 0 4px;">${escapeHtml(alb.title || "Shared Album")}</h1>
    <p style="font-size:14px;color:#a1a1aa;margin:0 0 14px;">${escapeHtml(alb.artist || "")}${alb.year && alb.year !== "Unknown" ? ` · ${escapeHtml(alb.year)}` : ""}</p>
    <p style="font-size:13px;color:#d4d4d8;line-height:1.45;margin:0 0 20px;">${escapeHtml(description)}</p>
    <a href="${escapeHtml(targetAppUrl)}" style="display:inline-block;padding:12px 22px;border-radius:14px;background:#f59e0b;color:#09090b;font-weight:700;text-decoration:none;">Open Full Story in Endgroove</a>
  </main>
  <script>window.location.replace(${JSON.stringify(targetAppUrl)});</script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300"
    }
  });
}

export default async (req) => handleSharePageRequest(req);
