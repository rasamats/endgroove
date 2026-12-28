import crypto from "node:crypto";
import { openScopedBlobStore } from "./lib/blob-store.mjs";
import { dispatchPushToUser } from "./notifications.mjs";

const DIRECTORY_KEY = "_public_directory";
const FEED_KEY = "recent_posts";
const SPINS_KEY = "recent_spins";

export function isGarbageCollectorHandle(raw) {
  const u = String(raw || "").trim().toLowerCase().replace(/^@/, "");
  if (!u) return true;
  if (u === "collector" || /^collector_[a-z0-9]{3,10}$/i.test(u)) return true;
  if (/^(guest|anon|anonymous|demo|sample|fake|bot|test|testuser|test_user|testaccount)[_0-9-]*$/i.test(u)) return true;
  return false;
}


export async function handleSocialRequest(req, { shelfStore: injectedShelfStore, feedStore: injectedFeedStore, pushStore: injectedPushStore = null, pushTransport = null, pushEnv = process.env, storeFactory = null } = {}) {
  const url = new URL(req.url);
  const shelfStore = await openScopedBlobStore("endgroove-shelves", { reqUrl: req.url, injectedStore: injectedShelfStore, storeFactory });
  const feedStore = await openScopedBlobStore("endgroove-social-feed", { reqUrl: req.url, injectedStore: injectedFeedStore, storeFactory });

  if (req.method === "GET") {
    const action = (url.searchParams.get("action") || "feed").toLowerCase();

    if (action === "directory") {
      const q = (url.searchParams.get("q") || "").trim().toLowerCase();
      const rawDir = (await shelfStore.get(DIRECTORY_KEY, { type: "json" })) || {};
      const cleanedDir = {};
      let prunedDir = false;
      for (const [k, u] of Object.entries(rawDir)) {
        if (!u || !u.username || isGarbageCollectorHandle(u.username)) {
          prunedDir = true;
          continue;
        }
        cleanedDir[k] = u;
      }
      if (prunedDir) {
        try { await shelfStore.setJSON(DIRECTORY_KEY, cleanedDir); } catch (_) {}
      }
      let users = Object.values(cleanedDir).filter(u => u && u.username && u.profilePublic);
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

    if (action === "connections") {
      const rawUser = url.searchParams.get("user") || "";
      const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      if (!user) return Response.json({ error: "Missing username" }, { status: 400 });

      const rawDir = (await shelfStore.get(DIRECTORY_KEY, { type: "json" })) || {};
      const rawGraph = (await shelfStore.get("_follow_graph", { type: "json" })) || {};
      const graph = { ...rawGraph };

      // Backfill any public directory users missing from _follow_graph
      for (const entry of Object.values(rawDir)) {
        const u = entry && entry.username ? String(entry.username).toLowerCase() : "";
        if (u && !Array.isArray(graph[u])) {
          const sh = await shelfStore.get(u, { type: "json" });
          graph[u] = sh && Array.isArray(sh.following)
            ? sh.following.map(h => String(h || "").toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28)).filter(Boolean)
            : [];
        }
      }

      if (!Array.isArray(graph[user])) {
        const selfShelf = await shelfStore.get(user, { type: "json" });
        graph[user] = selfShelf && Array.isArray(selfShelf.following)
          ? selfShelf.following.map(h => String(h || "").toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28)).filter(Boolean)
          : [];
      }

      const toSummary = (handle) => {
        const d = rawDir[handle];
        if (d && d.profilePublic) {
          return {
            username: d.username || handle,
            nickname: d.nickname || d.username || handle,
            avatarUrl: d.avatarUrl || "",
            recordCount: d.recordCount || 0,
            crateNames: Array.isArray(d.crateNames) ? d.crateNames : [],
            profilePublic: true
          };
        }
        return {
          username: handle,
          nickname: handle,
          avatarUrl: "",
          recordCount: 0,
          crateNames: [],
          profilePublic: false
        };
      };

      const followingHandles = Array.from(new Set(graph[user].filter(h => h && h !== user)));
      const followerHandles = [];
      for (const [other, list] of Object.entries(graph)) {
        if (other === user || !Array.isArray(list)) continue;
        if (list.some(h => String(h || "").toLowerCase() === user)) {
          followerHandles.push(other);
        }
      }

      const followers = Array.from(new Set(followerHandles)).map(toSummary);
      const following = followingHandles.map(toSummary);
      return Response.json({
        ok: true,
        user,
        followers,
        following,
        followerCount: followers.length,
        followingCount: following.length
      });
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

    if (action === "getalbumshare") {
      const rawId = String(url.searchParams.get("id") || "").trim();
      const shareId = rawId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
      if (!shareId || shareId.length < 4) {
        return Response.json({ error: "Invalid share link ID" }, { status: 400 });
      }
      const record = await feedStore.get(`album_share:${shareId}`, { type: "json" });
      if (!record || !record.album) {
        return Response.json({ error: "Shared album link not found" }, { status: 404 });
      }
      return Response.json({ ok: true, share: record });
    }

    if (action === "spins") {
      const rawSpins = (await feedStore.get(SPINS_KEY, { type: "json" })) || [];
      const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
      const now = Date.now();
      const spins = (Array.isArray(rawSpins) ? rawSpins : [])
        .filter(s => s && s.username && s.albumTitle && (now - Number(s.spunAt || 0)) <= sevenDaysMs)
        .slice(0, 120);
      const cleanSpins = spins.filter(s => s && !isGarbageCollectorHandle(s.username));
      return Response.json({ ok: true, spins: cleanSpins });
    }

    // Default: action === "feed"
    const rawPosts = (await feedStore.get(FEED_KEY, { type: "json" })) || [];
    const list = Array.isArray(rawPosts) ? rawPosts : [];
    const cleanPosts = list.filter(p => p && !isGarbageCollectorHandle(p.username));
    if (cleanPosts.length !== list.length) {
      try { await feedStore.setJSON(FEED_KEY, cleanPosts); } catch (_) {}
    }
    return Response.json({ ok: true, posts: cleanPosts });
  }

  if (req.method === "POST") {
    let body;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    if (String(body.action || "").toLowerCase() === "createalbumshare") {
      const alb = body.album && typeof body.album === "object" ? body.album : null;
      if (!alb || !alb.title) {
        return Response.json({ error: "Missing album details to share" }, { status: 400 });
      }
      const rawCover = String(alb.cover || "").trim();
      const safeCover = /^https?:\/\//i.test(rawCover)
        ? rawCover.slice(0, 2000)
        : (rawCover.startsWith("data:image/") && rawCover.length <= 260000 ? rawCover : "");

      const snapshot = {
        id: String(alb.id || "").slice(0, 80),
        title: String(alb.title || "").slice(0, 180),
        artist: String(alb.artist || "Unknown Artist").slice(0, 160),
        year: String(alb.year || "").slice(0, 16),
        label: String(alb.label || "").slice(0, 100),
        catalogNo: String(alb.catalogNo || "").slice(0, 80),
        genre: String(alb.genre || "").slice(0, 100),
        cover: safeCover,
        accent: String(alb.accent || "#f59e0b").slice(0, 24),
        tagline: String(alb.tagline || "").slice(0, 320),
        runtime: String(alb.runtime || "").slice(0, 40),
        story: Array.isArray(alb.story)
          ? alb.story.slice(0, 10).map(p => String(p || "").slice(0, 1400))
          : (alb.story ? [String(alb.story).slice(0, 2000)] : []),
        sessionFacts: Array.isArray(alb.sessionFacts)
          ? alb.sessionFacts.slice(0, 10).map(f => ({
              label: String(f && f.label || "").slice(0, 60),
              value: String(f && f.value || "").slice(0, 200)
            }))
          : [],
        historicalImportance: String(alb.historicalImportance || "").slice(0, 1200),
        titleOrigin: String(alb.titleOrigin || "").slice(0, 1000),
        genreInfluence: String(alb.genreInfluence || "").slice(0, 1000),
        recordingNotes: String(alb.recordingNotes || "").slice(0, 1000),
        personnel: Array.isArray(alb.personnel)
          ? alb.personnel.slice(0, 24).map(p => ({
              name: String(p && p.name || "").slice(0, 100),
              role: String(p && p.role || "").slice(0, 100),
              note: String(p && p.note || "").slice(0, 200)
            }))
          : [],
        tracks: Array.isArray(alb.tracks)
          ? alb.tracks.slice(0, 40).map(t => ({
              side: String(t && t.side || "").slice(0, 16),
              title: String(t && t.title || "").slice(0, 180),
              length: String(t && t.length || "").slice(0, 20)
            }))
          : [],
        bestPressings: Array.isArray(alb.bestPressings)
          ? alb.bestPressings.slice(0, 6).map(bp => ({
              name: String(bp && bp.name || "").slice(0, 140),
              note: String(bp && bp.note || "").slice(0, 300),
              discogsUrl: String(bp && bp.discogsUrl || "").slice(0, 400)
            }))
          : [],
        ratings: alb.ratings && typeof alb.ratings === "object" ? alb.ratings : undefined,
        pressing: alb.pressing && typeof alb.pressing === "object" ? alb.pressing : undefined,
        discogs: alb.discogs && typeof alb.discogs === "object" ? {
          releaseId: String(alb.discogs.releaseId || "").slice(0, 32),
          masterId: String(alb.discogs.masterId || "").slice(0, 32),
          releaseUrl: String(alb.discogs.releaseUrl || "").slice(0, 400),
          masterUrl: String(alb.discogs.masterUrl || "").slice(0, 400),
          marketplaceUrl: String(alb.discogs.marketplaceUrl || "").slice(0, 400),
          releaseLabel: String(alb.discogs.releaseLabel || "").slice(0, 160)
        } : undefined,
        isDiscogsImport: Boolean(alb.isDiscogsImport),
        storyLoaded: Boolean(alb.storyLoaded),
        storyLang: String(alb.storyLang || "en").slice(0, 12)
      };

      const shareId = crypto.randomBytes(6).toString("base64url").replace(/[^a-zA-Z0-9]/g, "").slice(0, 10)
        || `s${Date.now().toString(36)}`;
      const record = {
        shareId,
        album: snapshot,
        sharedBy: String(body.sharedBy || "").trim().slice(0, 48),
        sharedHandle: String(body.sharedHandle || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28),
        note: String(body.note || "").trim().slice(0, 280),
        rating: Number.isInteger(Number(body.rating)) && Number(body.rating) >= 1 && Number(body.rating) <= 5 ? Number(body.rating) : 0,
        crateName: String(body.crateName || "").trim().slice(0, 40),
        createdAt: Date.now()
      };
      await feedStore.setJSON(`album_share:${shareId}`, record);
      return Response.json({ ok: true, shareId, share: record });
    }

    if ((body.action || "share") === "share") {
      const rawUser = String(body.username || "").trim();
      const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      if (!user || isGarbageCollectorHandle(user)) {
        return Response.json({ error: "Sign in with a collector account to share to Community." }, { status: 400 });
      }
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
      try {
        const rawGraph = (await shelfStore.get("_follow_graph", { type: "json" })) || {};
        const followers = [];
        for (const [other, followingList] of Object.entries(rawGraph)) {
          if (!other || other === user || !Array.isArray(followingList)) continue;
          if (followingList.some(h => String(h || "").toLowerCase() === user)) {
            followers.push(other);
          }
        }
        const artistSuffix = post.artist && post.artist !== "Unknown Artist" ? ` — ${post.artist}` : "";
        for (const follower of followers.slice(0, 25)) {
          await dispatchPushToUser({
            reqUrl: req.url,
            store: injectedPushStore,
            storeFactory,
            transport: pushTransport,
            env: pushEnv,
            userId: follower,
            category: "feedUpdates",
            badge: 1,
            title: `${nickname} shared a record`,
            body: `${post.title}${artistSuffix}`,
            deepLink: "endgroove://?tab=community",
            collapseId: `post-${post.id}`,
            data: { postId: post.id, author: user }
          });
        }
      } catch {}
      return Response.json({ ok: true, post, posts: next });
    }

    if (String(body.action || "").toLowerCase() === "edit") {
      const postId = String(body.postId || "").trim();
      const rawUser = String(body.username || "").trim();
      const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      const note = String(body.note || "").trim().slice(0, 280);
      if (!postId) return Response.json({ error: "Missing postId" }, { status: 400 });
      if (!user) return Response.json({ error: "Missing username" }, { status: 400 });

      const existing = (await feedStore.get(FEED_KEY, { type: "json" })) || [];
      const list = Array.isArray(existing) ? existing : [];
      const idx = list.findIndex(p => p && p.id === postId);
      if (idx === -1) return Response.json({ error: "Post not found" }, { status: 404 });
      if (String(list[idx].username || "").toLowerCase() !== user) {
        return Response.json({ error: "You can only edit your own posts" }, { status: 403 });
      }
      const updated = { ...list[idx], note, updatedAt: Date.now() };
      const next = [...list];
      next[idx] = updated;
      await feedStore.setJSON(FEED_KEY, next);
      return Response.json({ ok: true, post: updated, posts: next });
    }

    if (String(body.action || "").toLowerCase() === "delete") {
      const postId = String(body.postId || "").trim();
      const rawUser = String(body.username || "").trim();
      const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      if (!postId) return Response.json({ error: "Missing postId" }, { status: 400 });
      if (!user) return Response.json({ error: "Missing username" }, { status: 400 });

      const existing = (await feedStore.get(FEED_KEY, { type: "json" })) || [];
      const list = Array.isArray(existing) ? existing : [];
      const idx = list.findIndex(p => p && p.id === postId);
      if (idx === -1) return Response.json({ error: "Post not found" }, { status: 404 });
      if (String(list[idx].username || "").toLowerCase() !== user) {
        return Response.json({ error: "You can only delete your own posts" }, { status: 403 });
      }
      const next = list.filter(p => p && p.id !== postId);
      await feedStore.setJSON(FEED_KEY, next);
      return Response.json({ ok: true, postId, posts: next });
    }

    if (String(body.action || "").toLowerCase() === "clear") {
      const rawUser = String(body.username || "").trim();
      const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      if (!user) return Response.json({ error: "Missing username" }, { status: 400 });

      const existing = (await feedStore.get(FEED_KEY, { type: "json" })) || [];
      const list = Array.isArray(existing) ? existing : [];
      const next = list.filter(p => p && String(p.username || "").toLowerCase() !== user);
      const removedCount = list.length - next.length;
      await feedStore.setJSON(FEED_KEY, next);
      return Response.json({ ok: true, removedCount, posts: next });
    }

    if (String(body.action || "").toLowerCase() === "spin") {
      const rawUser = String(body.username || "").trim();
      const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      if (!user) return Response.json({ error: "Missing username" }, { status: 400 });
      const albumTitle = String(body.albumTitle || "").trim().slice(0, 180);
      if (!albumTitle) return Response.json({ error: "Missing albumTitle" }, { status: 400 });

      const rawCover = String(body.albumCover || "").trim();
      const safeCover = /^https?:\/\//i.test(rawCover) ? rawCover.slice(0, 2000) : "";
      const rawAvatar = String(body.avatarUrl || "").trim();
      const safeAvatar = /^https?:\/\//i.test(rawAvatar) ? rawAvatar.slice(0, 2000) : "";
      const now = Date.now();
      const spin = {
        id: `spin_${now}_${crypto.randomBytes(4).toString("hex")}`,
        username: user,
        nickname: String(body.nickname || user).trim().slice(0, 48),
        avatarUrl: safeAvatar,
        albumId: String(body.albumId || "").trim().slice(0, 80),
        albumTitle,
        albumArtist: String(body.albumArtist || "Unknown Artist").trim().slice(0, 160),
        albumYear: String(body.albumYear || "").trim().slice(0, 16),
        albumCover: safeCover,
        source: ["listen", "record", "scan"].includes(String(body.source || "").toLowerCase())
          ? String(body.source).toLowerCase()
          : "record",
        spunAt: now
      };

      const existing = (await feedStore.get(SPINS_KEY, { type: "json" })) || [];
      const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
      const dedupeWindowMs = 10 * 60 * 1000;
      const list = (Array.isArray(existing) ? existing : []).filter(s => {
        if (!s || (now - Number(s.spunAt || 0)) > sevenDaysMs) return false;
        const sameUser = String(s.username || "").toLowerCase() === user;
        const sameAlbum = (spin.albumId && s.albumId === spin.albumId) ||
          (String(s.albumTitle || "").toLowerCase() === albumTitle.toLowerCase() &&
           String(s.albumArtist || "").toLowerCase() === spin.albumArtist.toLowerCase());
        if (sameUser && sameAlbum && (now - Number(s.spunAt || 0)) < dedupeWindowMs) return false;
        return true;
      });
      const next = [spin, ...list].slice(0, 120);
      await feedStore.setJSON(SPINS_KEY, next);
      try {
        const rawGraph = (await shelfStore.get("_follow_graph", { type: "json" })) || {};
        const followers = [];
        for (const [other, followingList] of Object.entries(rawGraph)) {
          if (!other || other === user || !Array.isArray(followingList)) continue;
          if (followingList.some(h => String(h || "").toLowerCase() === user)) {
            followers.push(other);
          }
        }
        const artistSuffix = spin.albumArtist && spin.albumArtist !== "Unknown Artist" ? ` — ${spin.albumArtist}` : "";
        for (const follower of followers.slice(0, 25)) {
          await dispatchPushToUser({
            reqUrl: req.url,
            store: injectedPushStore,
            storeFactory,
            transport: pushTransport,
            env: pushEnv,
            userId: follower,
            category: "feedUpdates",
            badge: 1,
            title: `${spin.nickname} is spinning`,
            body: `${spin.albumTitle}${artistSuffix}`,
            deepLink: "endgroove://?tab=community",
            collapseId: `spin-${spin.id}`,
            data: { spinId: spin.id, author: user }
          });
        }
      } catch {}
      return Response.json({ ok: true, spin, spins: next });
    }

    if (String(body.action || "").toLowerCase() === "reportcontent") {
      const reporter = String(body.reporter || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28) || "anonymous";
      const targetUser = String(body.targetUsername || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      const postId = String(body.postId || "").trim().slice(0, 120);
      const reason = String(body.reason || "inappropriate").trim().slice(0, 80);
      const details = String(body.details || "").trim().slice(0, 500);
      if (!targetUser && !postId) {
        return Response.json({ error: "Missing targetUsername or postId" }, { status: 400 });
      }
      const report = {
        id: `rep_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
        reporter,
        targetUsername: targetUser,
        postId,
        reason,
        details,
        status: "open",
        createdAt: Date.now()
      };
      const existing = (await feedStore.get("moderation_reports", { type: "json" })) || [];
      const next = [report, ...(Array.isArray(existing) ? existing : [])].slice(0, 500);
      await feedStore.setJSON("moderation_reports", next);
      return Response.json({ ok: true, reportId: report.id, status: report.status });
    }

    if (String(body.action || "").toLowerCase() === "blockuser") {
      const user = String(body.username || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      const targetUser = String(body.targetUsername || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      if (!user || !targetUser) {
        return Response.json({ error: "Missing username or targetUsername" }, { status: 400 });
      }
      if (user === targetUser) {
        return Response.json({ error: "You cannot block yourself" }, { status: 400 });
      }
      const key = `blocked:${user}`;
      const existing = (await feedStore.get(key, { type: "json" })) || [];
      const set = new Set((Array.isArray(existing) ? existing : []).map(x => String(x).toLowerCase()));
      set.add(targetUser);
      const blockedUsers = Array.from(set);
      await feedStore.setJSON(key, blockedUsers);
      return Response.json({ ok: true, blockedUsers });
    }

    if (String(body.action || "").toLowerCase() === "unblockuser") {
      const user = String(body.username || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      const targetUser = String(body.targetUsername || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      if (!user || !targetUser) {
        return Response.json({ error: "Missing username or targetUsername" }, { status: 400 });
      }
      const key = `blocked:${user}`;
      const existing = (await feedStore.get(key, { type: "json" })) || [];
      const blockedUsers = (Array.isArray(existing) ? existing : [])
        .map(x => String(x).toLowerCase())
        .filter(x => x !== targetUser);
      await feedStore.setJSON(key, blockedUsers);
      return Response.json({ ok: true, blockedUsers });
    }

    if (String(body.action || "").toLowerCase() === "getblockedusers") {
      const user = String(body.username || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      if (!user) return Response.json({ error: "Missing username" }, { status: 400 });
      const existing = (await feedStore.get(`blocked:${user}`, { type: "json" })) || [];
      return Response.json({ ok: true, blockedUsers: Array.isArray(existing) ? existing : [] });
    }

    if (String(body.action || "").toLowerCase() === "deleteuserdata") {
      const user = String(body.username || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);
      if (!user) return Response.json({ error: "Missing username" }, { status: 400 });
      const existingFeed = (await feedStore.get(FEED_KEY, { type: "json" })) || [];
      const nextFeed = (Array.isArray(existingFeed) ? existingFeed : []).filter(p => p && String(p.username || "").toLowerCase() !== user);
      await feedStore.setJSON(FEED_KEY, nextFeed);
      const existingSpins = (await feedStore.get(SPINS_KEY, { type: "json" })) || [];
      const nextSpins = (Array.isArray(existingSpins) ? existingSpins : []).filter(s => s && String(s.username || "").toLowerCase() !== user);
      await feedStore.setJSON(SPINS_KEY, nextSpins);
      if (typeof feedStore.delete === "function") {
        await feedStore.delete(`blocked:${user}`);
      } else {
        await feedStore.setJSON(`blocked:${user}`, []);
      }
      return Response.json({ ok: true, removedPosts: (Array.isArray(existingFeed) ? existingFeed.length : 0) - nextFeed.length });
    }

    return Response.json({ error: "Unknown social action" }, { status: 400 });
  }

  return new Response("Method Not Allowed", { status: 405 });
};

export default async (req) => handleSocialRequest(req);
