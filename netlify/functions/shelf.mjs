import { openScopedBlobStore } from "./lib/blob-store.mjs";
import { verifyToken } from "./auth.mjs";

const DIRECTORY_KEY = "_public_directory";

function looksLikeJwt(token) {
  return typeof token === "string" && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token.trim());
}

async function resolveShelfAccountId(req, { fetchImpl = null, isOfflineMockOnly = false } = {}) {
  const authHeader = req.headers.get("authorization") || "";
  const token = String(authHeader).replace(/^Bearer\s+/i, "").trim();
  if (!token) return "";
  const verified = verifyToken(token);
  if (verified && verified.sub) {
    return String(verified.sub).trim().toLowerCase();
  }
  if (!isOfflineMockOnly && looksLikeJwt(token)) {
    try {
      const url = new URL(req.url);
      const origin = `${url.protocol}//${url.host}`;
      const activeFetch = fetchImpl || fetch;
      const res = await activeFetch(`${origin}/.netlify/identity/user`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res && res.ok) {
        const userObj = await res.json().catch(() => null);
        if (userObj && (userObj.id || userObj.email)) {
          return String(userObj.id || userObj.email).trim().toLowerCase();
        }
      }
    } catch {}
  }
  return "";
}

export async function handleShelfRequest(req, { store: injectedStore, storeFactory = null, fetchImpl = null } = {}) {
  const url = new URL(req.url);
  const rawUser = url.searchParams.get("user") || "";
  const isPublicLookup = url.searchParams.get("public") === "1";
  const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
  const isOfflineMockOnly = Boolean((injectedStore || storeFactory) && !fetchImpl);
  const accountId = isPublicLookup ? "" : await resolveShelfAccountId(req, { fetchImpl, isOfflineMockOnly });
  const accountKey = accountId ? `account:${accountId}` : "";

  if (!user && !accountKey) {
    return Response.json({ error: "Missing user identifier" }, { status: 400 });
  }

  const store = await openScopedBlobStore("endgroove-shelves", { reqUrl: req.url, injectedStore, storeFactory });

  if (req.method === "GET") {
    let existing = null;
    if (!isPublicLookup && accountKey) {
      existing = await store.get(accountKey, { type: "json" });
    }
    if (!existing && user) {
      existing = await store.get(user, { type: "json" });
    }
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
    let existing = null;
    if (accountKey) {
      existing = await store.get(accountKey, { type: "json" });
    }
    if (!existing && user) {
      existing = await store.get(user, { type: "json" });
    }

    let crateIds = Array.isArray(body.crateIds) ? body.crateIds : [];
    let discogsCollectionIds = Array.isArray(body.discogsCollectionIds) ? body.discogsCollectionIds : [];
    let crates = Array.isArray(body.crates) ? body.crates : undefined;
    let albumCrateMap = body.albumCrateMap && typeof body.albumCrateMap === "object" ? body.albumCrateMap : {};
    let albumRatings = body.albumRatings && typeof body.albumRatings === "object" ? body.albumRatings : {};
    let importedAlbums = body.importedAlbums && typeof body.importedAlbums === "object" ? body.importedAlbums : {};
    let wantlistIds = Array.isArray(body.wantlistIds) ? body.wantlistIds : (existing && Array.isArray(existing.wantlistIds) ? existing.wantlistIds : []);
    let wantlistMeta = body.wantlistMeta && typeof body.wantlistMeta === "object" ? body.wantlistMeta : (existing && existing.wantlistMeta && typeof existing.wantlistMeta === "object" ? existing.wantlistMeta : {});
    let storeSessions = Array.isArray(body.storeSessions) ? body.storeSessions.slice(0, 60) : (existing && Array.isArray(existing.storeSessions) ? existing.storeSessions : []);
    let recentHistory = Array.isArray(body.recentHistory) ? body.recentHistory.slice(0, 250) : (existing && Array.isArray(existing.recentHistory) ? existing.recentHistory : []);
    let albumPurchaseInfo = body.albumPurchaseInfo && typeof body.albumPurchaseInfo === "object" ? body.albumPurchaseInfo : (existing && existing.albumPurchaseInfo && typeof existing.albumPurchaseInfo === "object" ? existing.albumPurchaseInfo : {});
    let retailersConfig = Array.isArray(body.retailersConfig) ? body.retailersConfig.slice(0, 30) : (existing && Array.isArray(existing.retailersConfig) ? existing.retailersConfig : undefined);
    let vinylGrades = body.vinylGrades && typeof body.vinylGrades === "object" ? body.vinylGrades : (existing && existing.vinylGrades && typeof existing.vinylGrades === "object" ? existing.vinylGrades : {});

    // Prevent accidental empty-shelf clobbering before a new device/session hydrates from cloud
    const allowEmptyOverwrite = Boolean(body.allowEmptyOverwrite);
    if (
      crateIds.length === 0 &&
      !allowEmptyOverwrite &&
      existing &&
      Array.isArray(existing.crateIds) &&
      existing.crateIds.length > 0
    ) {
      crateIds = existing.crateIds;
      discogsCollectionIds = Array.isArray(existing.discogsCollectionIds) ? existing.discogsCollectionIds : discogsCollectionIds;
      if (Array.isArray(existing.crates)) crates = existing.crates;
      if (existing.albumCrateMap && typeof existing.albumCrateMap === "object") albumCrateMap = existing.albumCrateMap;
      if (existing.albumRatings && typeof existing.albumRatings === "object") albumRatings = existing.albumRatings;
      if (existing.importedAlbums && typeof existing.importedAlbums === "object") importedAlbums = existing.importedAlbums;
      if (wantlistIds.length === 0 && Array.isArray(existing.wantlistIds) && existing.wantlistIds.length > 0) wantlistIds = existing.wantlistIds;
      if (Object.keys(wantlistMeta).length === 0 && existing.wantlistMeta && typeof existing.wantlistMeta === "object") wantlistMeta = existing.wantlistMeta;
      if (storeSessions.length === 0 && Array.isArray(existing.storeSessions) && existing.storeSessions.length > 0) storeSessions = existing.storeSessions;
    }

    const effectiveUser = user || (existing && existing.username) || accountId.replace(/[^a-z0-9._-]/g, "").slice(0, 28);
    const nickname = String(body.nickname || "").trim().slice(0, 40);
    const avatarUrl = String(body.avatarUrl || "").trim().slice(0, 260000);
    const payload = {
      accountId: accountId || (existing && existing.accountId) || "",
      username: effectiveUser,
      nickname: nickname || effectiveUser,
      avatarUrl,
      profilePublic: Boolean(body.profilePublic),
      crateIds,
      discogsCollectionIds,
      crates,
      albumCrateMap,
      albumRatings,
      following: Array.isArray(body.following) ? body.following.filter(Boolean) : [],
      streamingService: body.streamingService || "apple",
      feedClearedAt: Math.max(0, Number(body.feedClearedAt) || 0),
      shelfViewPrefs: body.shelfViewPrefs && typeof body.shelfViewPrefs === "object" ? body.shelfViewPrefs : undefined,
      importedAlbums,
      wantlistIds,
      wantlistMeta,
      storeSessions,
      recentHistory,
      albumPurchaseInfo,
      retailersConfig,
      vinylGrades,
      updatedAt: Date.now()
    };

    if (accountKey) {
      await store.setJSON(accountKey, payload);
    }
    if (effectiveUser) {
      await store.setJSON(effectiveUser, payload);
    }

    // Keep public collector directory in sync
    if (effectiveUser) {
      try {
        const dir = (await store.get(DIRECTORY_KEY, { type: "json" })) || {};
        if (payload.profilePublic) {
          const firstId = crateIds[0] || "";
          const firstAlbum = firstId && importedAlbums[firstId] ? importedAlbums[firstId] : null;
          dir[effectiveUser] = {
            username: effectiveUser,
            nickname: payload.nickname,
            avatarUrl: payload.avatarUrl,
            profilePublic: true,
            recordCount: crateIds.length,
            crateNames: (Array.isArray(crates) ? crates : []).slice(0, 6).map(c => c && c.name).filter(Boolean),
            topAlbumTitle: firstAlbum ? firstAlbum.title : "",
            topAlbumArtist: firstAlbum ? firstAlbum.artist : "",
            updatedAt: payload.updatedAt
          };
        } else {
          delete dir[effectiveUser];
        }
        await store.setJSON(DIRECTORY_KEY, dir);
      } catch {}

      // Keep lightweight follow graph in sync so Community can list followers & following
      try {
        const graph = (await store.get("_follow_graph", { type: "json" })) || {};
        const cleanFollowing = Array.from(new Set(
          (payload.following || [])
            .map(h => String(h || "").toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28))
            .filter(h => h && h !== effectiveUser)
        ));
        graph[effectiveUser] = cleanFollowing;
        await store.setJSON("_follow_graph", graph);
      } catch {}
    }

    return Response.json({ ok: true, ...payload });
  }

  return new Response("Method Not Allowed", { status: 405 });
}

export default async (req) => handleShelfRequest(req);
