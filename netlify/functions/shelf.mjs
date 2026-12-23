import { openScopedBlobStore } from "./lib/blob-store.mjs";

const DIRECTORY_KEY = "_public_directory";

export async function handleShelfRequest(req, { store: injectedStore, storeFactory = null } = {}) {
  const url = new URL(req.url);
  const rawUser = url.searchParams.get("user") || "";
  const isPublicLookup = url.searchParams.get("public") === "1";
  const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);

  if (!user) {
    return Response.json({ error: "Missing user identifier" }, { status: 400 });
  }

  const store = await openScopedBlobStore("endgroove-shelves", { reqUrl: req.url, injectedStore, storeFactory });

  if (req.method === "GET") {
    const existing = await store.get(user, { type: "json" });
    if (isPublicLookup) {
      if (!existing || !existing.profilePublic) {
        return Response.json({ error: "This profile is private.", isPrivate: true }, { status: 403 });
      }
      return Response.json({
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
      });
    }
    return Response.json(existing || null);
  }

  if (req.method === "POST") {
    const body = await req.json();
    const crateIds = Array.isArray(body.crateIds) ? body.crateIds : [];
    const crates = Array.isArray(body.crates) ? body.crates : [];
    const importedAlbums = body.importedAlbums && typeof body.importedAlbums === "object" ? body.importedAlbums : {};
    const nickname = String(body.nickname || "").trim().slice(0, 40);
    const avatarUrl = String(body.avatarUrl || "").trim().slice(0, 260000);
    const payload = {
      username: user,
      nickname: nickname || user,
      avatarUrl,
      profilePublic: Boolean(body.profilePublic),
      crateIds,
      discogsCollectionIds: Array.isArray(body.discogsCollectionIds) ? body.discogsCollectionIds : [],
      crates: Array.isArray(body.crates) ? body.crates : undefined,
      albumCrateMap: body.albumCrateMap && typeof body.albumCrateMap === "object" ? body.albumCrateMap : {},
      albumRatings: body.albumRatings && typeof body.albumRatings === "object" ? body.albumRatings : {},
      following: Array.isArray(body.following) ? body.following.filter(Boolean) : [],
      streamingService: body.streamingService || "apple",
      feedClearedAt: Math.max(0, Number(body.feedClearedAt) || 0),
      shelfViewPrefs: body.shelfViewPrefs && typeof body.shelfViewPrefs === "object" ? body.shelfViewPrefs : undefined,
      importedAlbums,
      updatedAt: Date.now()
    };
    await store.setJSON(user, payload);

    // Keep public collector directory in sync
    try {
      const dir = (await store.get(DIRECTORY_KEY, { type: "json" })) || {};
      if (payload.profilePublic) {
        const firstId = crateIds[0] || "";
        const firstAlbum = firstId && importedAlbums[firstId] ? importedAlbums[firstId] : null;
        dir[user] = {
          username: user,
          nickname: payload.nickname,
          avatarUrl: payload.avatarUrl,
          profilePublic: true,
          recordCount: crateIds.length,
          crateNames: crates.slice(0, 6).map(c => c && c.name).filter(Boolean),
          topAlbumTitle: firstAlbum ? firstAlbum.title : "",
          topAlbumArtist: firstAlbum ? firstAlbum.artist : "",
          updatedAt: payload.updatedAt
        };
      } else {
        delete dir[user];
      }
      await store.setJSON(DIRECTORY_KEY, dir);
    } catch {}

    // Keep lightweight follow graph in sync so Community can list followers & following
    try {
      const graph = (await store.get("_follow_graph", { type: "json" })) || {};
      const cleanFollowing = Array.from(new Set(
        (payload.following || [])
          .map(h => String(h || "").toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28))
          .filter(h => h && h !== user)
      ));
      graph[user] = cleanFollowing;
      await store.setJSON("_follow_graph", graph);
    } catch {}

    return Response.json({ ok: true, ...payload });
  }

  return new Response("Method Not Allowed", { status: 405 });
};

export default async (req) => handleShelfRequest(req);
