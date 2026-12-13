import { openScopedBlobStore } from "./lib/blob-store.mjs";

const DIRECTORY_KEY = "_public_directory";
const FEED_KEY = "recent_posts";

export async function handleSocialRequest(req, { shelfStore: injectedShelfStore, feedStore: injectedFeedStore, storeFactory = null } = {}) {
  const url = new URL(req.url);
  const shelfStore = await openScopedBlobStore("endgroove-shelves", { reqUrl: req.url, injectedStore: injectedShelfStore, storeFactory });
  const feedStore = await openScopedBlobStore("endgroove-social-feed", { reqUrl: req.url, injectedStore: injectedFeedStore, storeFactory });

  if (req.method === "GET") {
    const action = (url.searchParams.get("action") || "feed").toLowerCase();

    if (action === "directory") {
      const q = (url.searchParams.get("q") || "").trim().toLowerCase();
      const rawDir = (await shelfStore.get(DIRECTORY_KEY, { type: "json" })) || {};
      let users = Object.values(rawDir).filter(u => u && u.username && u.profilePublic);
      if (q) {
        users = users.filter(u => {
          const hay = [
            u.username,
            u.nickname || "",
            ...(Array.isArray(u.crateNames) ? u.crateNames : []),
            u.topAlbumTitle || "",
            u.topAlbumArtist || ""
          ].join(" ").toLowerCase();
          return hay.includes(q);
        });
      }
      users.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return Response.json({ ok: true, users: users.slice(0, 60) });
    }

    if (action === "profile") {
      const rawUser = url.searchParams.get("user") || "";
      const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      if (!user) return Response.json({ error: "Missing username" }, { status: 400 });
      const existing = await shelfStore.get(user, { type: "json" });
      if (!existing || !existing.profilePublic) {
        return Response.json({ error: "This profile is private.", isPrivate: true }, { status: 403 });
      }
      return Response.json({
        ok: true,
        profile: {
          username: existing.username || user,
          nickname: existing.nickname || existing.username || user,
          avatarUrl: existing.avatarUrl || "",
          profilePublic: true,
          crateIds: existing.crateIds || [],
          crates: existing.crates || [],
          albumCrateMap: existing.albumCrateMap || {},
          albumRatings: existing.albumRatings || {},
          importedAlbums: existing.importedAlbums || {},
          updatedAt: existing.updatedAt || null
        }
      });
    }

    // Default: action === "feed"
    const posts = (await feedStore.get(FEED_KEY, { type: "json" })) || [];
    return Response.json({ ok: true, posts: Array.isArray(posts) ? posts : [] });
  }

  if (req.method === "POST") {
    let body;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    if ((body.action || "share") === "share") {
      const rawUser = String(body.username || "").trim();
      const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28) || "collector";
      const nickname = String(body.nickname || "").trim().slice(0, 40) || user;
      const avatarUrl = String(body.avatarUrl || "").trim().slice(0, 260000);
      const alb = body.album && typeof body.album === "object" ? body.album : null;
      if (!alb || !alb.title) {
        return Response.json({ error: "Missing album details to share" }, { status: 400 });
      }
      const post = {
        id: `post-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        username: user,
        nickname,
        avatarUrl,
        albumId: String(alb.id || ""),
        title: String(alb.title || "").slice(0, 140),
        artist: String(alb.artist || "Unknown Artist").slice(0, 120),
        year: String(alb.year || "").slice(0, 16),
        cover: String(alb.cover || ""),
        discogsReleaseId: String(alb.discogsReleaseId || ""),
        label: String(alb.label || "").slice(0, 80),
        catalogNo: String(alb.catalogNo || "").slice(0, 60),
        crateName: String(body.crateName || "").slice(0, 40),
        rating: Number.isInteger(Number(body.rating)) && Number(body.rating) >= 1 && Number(body.rating) <= 5 ? Number(body.rating) : 0,
        note: String(body.note || "").trim().slice(0, 280),
        createdAt: Date.now()
      };

      const existing = (await feedStore.get(FEED_KEY, { type: "json" })) || [];
      const next = [post, ...(Array.isArray(existing) ? existing : [])].slice(0, 100);
      await feedStore.setJSON(FEED_KEY, next);
      return Response.json({ ok: true, post, posts: next });
    }

    return Response.json({ error: "Unknown social action" }, { status: 400 });
  }

  return new Response("Method Not Allowed", { status: 405 });
};

export default async (req) => handleSocialRequest(req);
