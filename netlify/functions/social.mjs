import crypto from "node:crypto";
import { openScopedBlobStore } from "./lib/blob-store.mjs";

const DIRECTORY_KEY = "_public_directory";
const FEED_KEY = "recent_posts";
const SPINS_KEY = "recent_spins";
const PUBLIC_READ = { type: "json", consistency: "strong" };
const NO_STORE = { "Cache-Control": "no-store" };
const OWNER_PAGE_SIZE = 24;

function discogsNumber(value, release = false) {
  if (typeof value !== "string" && !Number.isSafeInteger(value)) return "";
  const text = String(value).trim();
  const digits = release ? text.replace(/^discogs-/, "") : text;
  return /^[1-9]\d{0,15}$/.test(digits) ? digits : "";
}

// Keep this fallback in step with shelfIdentity and normalizeArtistTitleKey.
// A generic label, a partial name or a title alone cannot establish ownership.
function albumName(artist, title) {
  if (typeof artist !== "string" || typeof title !== "string" || artist.length > 512 || title.length > 512) return "";
  const clean = s => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const a = clean(artist.trim().replace(/\s*\(\d+\)$/, ""));
  const t = clean(title);
  if (!a || !t || /^(unknown|unknown artist|various|various artists)$/.test(a) ||
      /^(unknown|untitled|untitled release)$/.test(t)) return "";
  return a + "||" + t;
}

function ownedEdition(shelf, target) {
  let kind = "";
  // The metadata map can still contain a transferred record. Only crateIds
  // represents the current collection, even when the directory says otherwise.
  const albums = shelf.importedAlbums;
  for (const id of shelf.crateIds) {
    if (typeof id !== "string" || !id) continue;
    const album = albums && Object.hasOwn(albums, id) ? albums[id] : null;
    const d = album?.discogs || album;
    const release = discogsNumber(d?.releaseId || album?.discogsReleaseId, true);
    const master = discogsNumber(d?.masterId || (typeof d?.masterUrl === "string" && d.masterUrl.match(/\/master\/(\d+)/i)?.[1]));
    if (target.master && master && target.master !== master) continue;
    if (target.release && release === target.release) {
      if (!target.unconfirmed && !album.pressingUnconfirmed) return "exact";
      kind = "album";
    } else if ((target.master && target.master === master) ||
               (target.release && !release && id === "discogs-" + target.release) ||
               (target.name && target.name === albumName(album?.artist, album?.title))) {
      // Keep checking in case the collector also has this particular pressing.
      kind = "album";
    }
  }
  return kind;
}

async function findOwners(body, storeOptions) {
  const reply = (payload, status = 200) => Response.json(payload, { status, headers: NO_STORE });
  const target = {
    release: discogsNumber(body.releaseId, true),
    master: discogsNumber(body.masterId),
    name: albumName(body.artist, body.title),
    unconfirmed: Boolean(body.pressingUnconfirmed)
  };
  const cursor = body.cursor ?? "";
  if (!target.release && !target.master && !target.name) return reply({ error: "Missing album identity" }, 400);
  if (typeof cursor !== "string" || !/^\d{0,9}$/.test(cursor)) return reply({ error: "Invalid cursor" }, 400);
  const offset = Number(cursor);
  const exclude = typeof body.exclude === "string" ? body.exclude.trim().toLowerCase().replace(/^@/, "") : "";
  try {
    const store = await openScopedBlobStore("endgroove-shelves", storeOptions);
    const dir = await store.get(DIRECTORY_KEY, PUBLIC_READ) || {};
    const handles = Object.keys(dir).filter(handle =>
      handle !== exclude && handle !== DIRECTORY_KEY && /^[a-z0-9._-]{1,28}$/.test(handle) &&
      dir[handle]?.profilePublic === true && dir[handle].username === handle
    ).sort();
    const page = handles.slice(offset, offset + OWNER_PAGE_SIZE);
    const owners = [];
    // Directory entries are hints, never proof of current visibility. Bound
    // concurrent reads because a single shelf may hold thousands of records.
    for (let i = 0; i < page.length; i += 4) {
      const batch = await Promise.all(page.slice(i, i + 4).map(async username => {
        const shelf = await store.get(username, PUBLIC_READ);
        if (shelf?.profilePublic !== true || shelf.username !== username || !Array.isArray(shelf.crateIds)) return null;
        const kind = ownedEdition(shelf, target);
        const nickname = typeof shelf.nickname === "string" ? shelf.nickname.trim().slice(0, 40) : "";
        return kind ? { username, nickname: nickname || username, kind } : null;
      }));
      owners.push(...batch.filter(Boolean));
    }
    const end = offset + page.length;
    return reply({ ok: true, owners, nextCursor: end < handles.length ? String(end) : "" });
  } catch {
    return reply({ error: "Could not check public shelves. Please try again." }, 503);
  }
}

export async function handleSocialRequest(req, { shelfStore: injectedShelfStore, feedStore: injectedFeedStore, storeFactory = null } = {}) {
  const url = new URL(req.url);
  const shelfOptions = { reqUrl: req.url, injectedStore: injectedShelfStore, storeFactory };
  let body;
  if (req.method === "POST") {
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return Response.json({ error: "Invalid request" }, { status: 400 });
    }
    if (String(body.action || "").toLowerCase() === "owners") return findOwners(body, shelfOptions);
  }
  const shelfStore = await openScopedBlobStore("endgroove-shelves", shelfOptions);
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
      const existing = await shelfStore.get(user, PUBLIC_READ);
      if (existing?.profilePublic !== true) {
        return Response.json({ error: "This profile is private.", isPrivate: true }, { status: 403, headers: NO_STORE });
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
      }, { headers: NO_STORE });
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
      return Response.json({ ok: true, spins });
    }

    // Default: action === "feed"
    const posts = (await feedStore.get(FEED_KEY, { type: "json" })) || [];
    return Response.json({ ok: true, posts: Array.isArray(posts) ? posts : [] });
  }

  if (req.method === "POST") {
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
      return Response.json({ ok: true, spin, spins: next });
    }

    return Response.json({ error: "Unknown social action" }, { status: 400 });
  }

  return new Response("Method Not Allowed", { status: 405 });
};

export default async (req) => handleSocialRequest(req);
