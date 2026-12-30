import crypto from "node:crypto";
import { openScopedBlobStore } from "./lib/blob-store.mjs";
import { dispatchPushToUser } from "./notifications.mjs";

const TRANSFERS_KEY = "all_transfers";

function cleanHandle(raw) {
  return String(raw || "").trim().toLowerCase().replace(/^@+/, "").replace(/[^a-z0-9._-]/g, "").slice(0, 28);
}

function sanitizeAlbumSnapshot(alb) {
  if (!alb || typeof alb !== "object" || !alb.title) return null;
  const rawCover = String(alb.cover || "").trim();
  const safeCover = /^https?:\/\//i.test(rawCover) ? rawCover.slice(0, 2000) : "";
  const relId = alb.discogs && alb.discogs.releaseId ? String(alb.discogs.releaseId).trim().slice(0, 40) : "";
  const masterId = alb.discogs && alb.discogs.masterId ? String(alb.discogs.masterId).trim().slice(0, 40) : "";
  return {
    id: String(alb.id || `tr_${crypto.randomBytes(4).toString("hex")}`).trim().slice(0, 80),
    title: String(alb.title || "").trim().slice(0, 180),
    artist: String(alb.artist || "Unknown Artist").trim().slice(0, 160),
    year: String(alb.year || "").trim().slice(0, 16),
    label: String(alb.label || "").trim().slice(0, 100),
    catalogNo: String(alb.catalogNo || "").trim().slice(0, 80),
    genre: String(alb.genre || "").trim().slice(0, 100),
    cover: safeCover,
    discogs: { releaseId: relId, masterId },
    isDiscogsImport: true
  };
}

export async function handleTransfersRequest(req, { transferStore: injectedTransferStore, shelfStore: injectedShelfStore, pushStore: injectedPushStore = null, pushTransport = null, pushEnv = process.env, storeFactory = null } = {}) {
  const url = new URL(req.url);
  const transferStore = await openScopedBlobStore("endgroove-transfers", {
    reqUrl: req.url,
    injectedStore: injectedTransferStore,
    storeFactory
  });
  const shelfStore = await openScopedBlobStore("endgroove-shelves", {
    reqUrl: req.url,
    injectedStore: injectedShelfStore,
    storeFactory
  });

  if (req.method === "GET") {
    const user = cleanHandle(url.searchParams.get("user") || "");
    if (!user) return Response.json({ error: "Missing user" }, { status: 400 });
    const raw = (await transferStore.get(TRANSFERS_KEY, { type: "json" })) || [];
    const list = (Array.isArray(raw) ? raw : [])
      .filter(t => t && (t.fromUser === user || t.toUser === user))
      .sort((a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0));
    return Response.json({ ok: true, transfers: list.slice(0, 100) });
  }

  if (req.method === "POST") {
    let body;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const action = String(body.action || "").trim().toLowerCase();
    const rawList = (await transferStore.get(TRANSFERS_KEY, { type: "json" })) || [];
    const list = Array.isArray(rawList) ? rawList.filter(Boolean) : [];

    if (action === "create") {
      const type = String(body.type || "offer").toLowerCase() === "ask" ? "ask" : "offer";
      const initiator = cleanHandle(body.initiator || body.username || "");
      const counterparty = cleanHandle(body.counterparty || body.targetUser || "");
      if (!initiator || !counterparty) {
        return Response.json({ error: "Both initiator and counterparty handles are required" }, { status: 400 });
      }
      if (initiator === counterparty) {
        return Response.json({ error: "Cannot transfer a record to yourself" }, { status: 400 });
      }
      const albumSnapshot = sanitizeAlbumSnapshot(body.album);
      if (!albumSnapshot) {
        return Response.json({ error: "Missing album details for transfer" }, { status: 400 });
      }

      const fromUser = type === "offer" ? initiator : counterparty;
      const toUser = type === "offer" ? counterparty : initiator;
      const now = Date.now();
      const ticket = {
        id: `xfer_${now}_${crypto.randomBytes(4).toString("hex")}`,
        type,
        initiator,
        fromUser,
        toUser,
        albumId: albumSnapshot.id,
        albumSnapshot,
        releaseId: albumSnapshot.discogs.releaseId || "",
        note: String(body.note || "").trim().slice(0, 280),
        status: "pending",
        discogsRemovalStatus: "pending",
        discogsAddStatus: "pending",
        createdAt: now,
        updatedAt: now
      };

      const next = [ticket, ...list].slice(0, 300);
      await transferStore.setJSON(TRANSFERS_KEY, next);
      try {
        const verb = type === "offer" ? "offered you" : "requested";
        const artistSuffix = albumSnapshot.artist && albumSnapshot.artist !== "Unknown Artist" ? ` by ${albumSnapshot.artist}` : "";
        await dispatchPushToUser({
          reqUrl: req.url,
          store: injectedPushStore,
          storeFactory,
          transport: pushTransport,
          env: pushEnv,
          userId: counterparty,
          category: "crateTransfers",
          title: type === "offer" ? "Record Transfer Offer" : "Record Transfer Request",
          body: `@${initiator} ${verb} "${albumSnapshot.title}"${artistSuffix}.`,
          deepLink: "endgroove://?tab=community",
          collapseId: `transfer-${ticket.id}`,
          data: { transferId: ticket.id, type, fromUser, toUser }
        });
      } catch {}
      const userTransfers = next.filter(t => t.fromUser === initiator || t.toUser === initiator);
      return Response.json({ ok: true, transfer: ticket, transfers: userTransfers });
    }

    if (action === "respond") {
      const transferId = String(body.transferId || "").trim();
      const actor = cleanHandle(body.actor || body.username || "");
      const decision = String(body.decision || "").trim().toLowerCase();
      if (!transferId || !actor || !["accept", "decline", "cancel"].includes(decision)) {
        return Response.json({ error: "Missing transferId, actor, or valid decision" }, { status: 400 });
      }
      const idx = list.findIndex(t => t && t.id === transferId);
      if (idx === -1) return Response.json({ error: "Transfer not found" }, { status: 404 });
      const ticket = { ...list[idx] };
      if (ticket.status !== "pending") {
        return Response.json({ error: `Transfer is already ${ticket.status}` }, { status: 409 });
      }

      if (decision === "cancel") {
        if (actor !== ticket.initiator) {
          return Response.json({ error: "Only the initiator can cancel a pending transfer" }, { status: 403 });
        }
        ticket.status = "cancelled";
        ticket.updatedAt = Date.now();
      } else {
        const expectedResponder = ticket.type === "offer" ? ticket.toUser : ticket.fromUser;
        if (actor !== expectedResponder) {
          return Response.json({ error: "Only the receiving collector can respond to this transfer" }, { status: 403 });
        }
        if (decision === "decline") {
          ticket.status = "declined";
          ticket.updatedAt = Date.now();
        } else {
          // Accept: move album from fromUser's cloud shelf to toUser's cloud shelf
          const fromShelf = (await shelfStore.get(ticket.fromUser, { type: "json" })) || null;
          if (fromShelf && Array.isArray(fromShelf.crateIds)) {
            const nextFromIds = fromShelf.crateIds.filter(id => id !== ticket.albumId);
            const nextFromDiscogs = Array.isArray(fromShelf.discogsCollectionIds)
              ? fromShelf.discogsCollectionIds.filter(id => id !== ticket.albumId)
              : [];
            const nextFromCrateMap = fromShelf.albumCrateMap && typeof fromShelf.albumCrateMap === "object"
              ? { ...fromShelf.albumCrateMap }
              : {};
            delete nextFromCrateMap[ticket.albumId];
            await shelfStore.setJSON(ticket.fromUser, {
              ...fromShelf,
              crateIds: nextFromIds,
              discogsCollectionIds: nextFromDiscogs,
              albumCrateMap: nextFromCrateMap,
              updatedAt: Date.now()
            });
          }

          const toShelf = (await shelfStore.get(ticket.toUser, { type: "json" })) || {
            username: ticket.toUser,
            crateIds: [],
            discogsCollectionIds: [],
            crates: [],
            albumCrateMap: {},
            albumRatings: {},
            importedAlbums: {}
          };
          const toIds = Array.isArray(toShelf.crateIds) ? toShelf.crateIds.slice() : [];
          if (!toIds.includes(ticket.albumId)) toIds.unshift(ticket.albumId);
          const toImported = toShelf.importedAlbums && typeof toShelf.importedAlbums === "object"
            ? { ...toShelf.importedAlbums }
            : {};
          if (ticket.albumSnapshot) {
            toImported[ticket.albumId] = ticket.albumSnapshot;
          }
          await shelfStore.setJSON(ticket.toUser, {
            ...toShelf,
            crateIds: toIds,
            importedAlbums: toImported,
            updatedAt: Date.now()
          });

          ticket.status = "accepted";
          ticket.acceptedAt = Date.now();
          ticket.updatedAt = ticket.acceptedAt;
        }
      }

      list[idx] = ticket;
      await transferStore.setJSON(TRANSFERS_KEY, list);
      if ((decision === "accept" || decision === "decline") && ticket.initiator && ticket.initiator !== actor) {
        try {
          const title = decision === "accept" ? "Transfer Accepted" : "Transfer Declined";
          const albumTitle = (ticket.albumSnapshot && ticket.albumSnapshot.title) || "your record";
          await dispatchPushToUser({
            reqUrl: req.url,
            store: injectedPushStore,
            storeFactory,
            transport: pushTransport,
          env: pushEnv,
            userId: ticket.initiator,
            category: "crateTransfers",
            title,
            body: `@${actor} ${decision === "accept" ? "accepted" : "declined"} "${albumTitle}".`,
            deepLink: "endgroove://?tab=community",
            collapseId: `transfer-${ticket.id}`,
            data: { transferId: ticket.id, status: ticket.status }
          });
        } catch {}
      }
      const userTransfers = list.filter(t => t.fromUser === actor || t.toUser === actor);
      return Response.json({ ok: true, transfer: ticket, transfers: userTransfers });
    }

    if (action === "reconcile") {
      const transferId = String(body.transferId || "").trim();
      const actor = cleanHandle(body.actor || body.username || "");
      const side = String(body.side || "").trim().toLowerCase();
      const result = String(body.result || "done").trim().toLowerCase() === "skipped" ? "skipped" : "done";
      if (!transferId || !actor || !["remove", "add"].includes(side)) {
        return Response.json({ error: "Missing transferId, actor, or valid side (remove|add)" }, { status: 400 });
      }
      const idx = list.findIndex(t => t && t.id === transferId);
      if (idx === -1) return Response.json({ error: "Transfer not found" }, { status: 404 });
      const ticket = { ...list[idx] };
      if (ticket.status !== "accepted" && ticket.status !== "completed") {
        return Response.json({ error: "Transfer must be accepted before Discogs reconciliation" }, { status: 409 });
      }
      if (side === "remove" && actor !== ticket.fromUser) {
        return Response.json({ error: "Only the original owner can reconcile Discogs removal" }, { status: 403 });
      }
      if (side === "add" && actor !== ticket.toUser) {
        return Response.json({ error: "Only the recipient can reconcile Discogs addition" }, { status: 403 });
      }

      if (side === "remove") ticket.discogsRemovalStatus = result;
      if (side === "add") ticket.discogsAddStatus = result;
      const now = Date.now();
      ticket.updatedAt = now;
      if (ticket.discogsRemovalStatus !== "pending" && ticket.discogsAddStatus !== "pending") {
        ticket.status = "completed";
        ticket.completedAt = now;
      }

      list[idx] = ticket;
      await transferStore.setJSON(TRANSFERS_KEY, list);
      const userTransfers = list.filter(t => t.fromUser === actor || t.toUser === actor);
      return Response.json({ ok: true, transfer: ticket, transfers: userTransfers });
    }

    if (action === "delete") {
      const actor = cleanHandle(body.user || body.actor || "");
      const ids = Array.isArray(body.transferIds)
        ? body.transferIds.map(x => String(x || "").trim()).filter(Boolean)
        : (body.transferId ? [String(body.transferId).trim()] : []);
      if (!actor || ids.length === 0) {
        return Response.json({ error: "Missing user or transferId(s)" }, { status: 400 });
      }
      const idSet = new Set(ids);
      const raw = (await transferStore.get(TRANSFERS_KEY, { type: "json" })) || [];
      const nextAll = (Array.isArray(raw) ? raw : []).filter(t => {
        if (!t || !idSet.has(t.id)) return true;
        return t.fromUser !== actor && t.toUser !== actor;
      });
      await transferStore.setJSON(TRANSFERS_KEY, nextAll);
      const userList = nextAll.filter(t => t && (t.fromUser === actor || t.toUser === actor));
      return Response.json({ ok: true, transfers: userList });
    }

    if (action === "create_claim_link") {
      const initiator = cleanHandle(body.initiator || body.username || "");
      if (!initiator) {
        return Response.json({ error: "Initiator handle is required" }, { status: 400 });
      }
      const baseSnap = sanitizeAlbumSnapshot(body.album);
      if (!baseSnap) {
        return Response.json({ error: "Missing album details for transfer" }, { status: 400 });
      }
      const safeSnapshot = { ...baseSnap };
      delete safeSnapshot.playHistory;
      delete safeSnapshot.play_history;
      delete safeSnapshot.purchasePrice;
      delete safeSnapshot.purchase_price;
      delete safeSnapshot.storeName;
      delete safeSnapshot.store_name;
      delete safeSnapshot.pendingCoords;
      delete safeSnapshot.pending_coords;
      if (body.includePersonalNotes && body.album && (body.album.personalNotes || body.album.personal_notes)) {
        safeSnapshot.personalNotes = String(body.album.personalNotes || body.album.personal_notes).slice(0, 500);
      } else {
        delete safeSnapshot.personalNotes;
        delete safeSnapshot.personal_notes;
      }
      if (body.includeCustomTags && body.album && Array.isArray(body.album.customTags)) {
        safeSnapshot.customTags = body.album.customTags.slice(0, 20).map(x => String(x || "").trim()).filter(Boolean);
      } else {
        delete safeSnapshot.customTags;
        delete safeSnapshot.custom_tags;
      }
      const now = Date.now();
      const id = `xfer_${now}_${crypto.randomBytes(4).toString("hex")}`;
      const claimToken = crypto.randomBytes(8).toString("hex");
      const origin = String(body.origin || "https://endgroove.netlify.app").replace(/\/$/, "");
      const claimUrl = `${origin}/?claim=${encodeURIComponent(id)}&t=${encodeURIComponent(claimToken)}`;
      const ticket = {
        id,
        type: "claim_link",
        initiator,
        fromUser: initiator,
        toUser: "",
        albumId: safeSnapshot.id,
        albumSnapshot: safeSnapshot,
        releaseId: (safeSnapshot.discogs && safeSnapshot.discogs.releaseId) || "",
        claimToken,
        claimUrl,
        mirrorToDiscogs: Boolean(body.mirrorToDiscogs),
        status: "pending",
        createdAt: now,
        updatedAt: now
      };
      const next = [ticket, ...list].slice(0, 300);
      await transferStore.setJSON(TRANSFERS_KEY, next);
      return Response.json({ ok: true, transfer: ticket, claimUrl });
    }

    if (action === "redeem_claim") {
      const transferId = String(body.transferId || "").trim();
      const claimToken = String(body.claimToken || body.token || "").trim();
      const claimer = cleanHandle(body.claimer || body.username || "");
      if (!transferId || !claimToken || !claimer) {
        return Response.json({ error: "Missing transferId, claimToken, or claimer" }, { status: 400 });
      }
      const idx = list.findIndex(t => t.id === transferId);
      if (idx === -1) {
        return Response.json({ error: "Transfer not found" }, { status: 404 });
      }
      const ticket = list[idx];
      if (ticket.status !== "pending") {
        return Response.json({ error: `Transfer is already ${ticket.status}` }, { status: 409 });
      }
      if (!ticket.claimToken || ticket.claimToken !== claimToken) {
        return Response.json({ error: "Invalid claim token" }, { status: 403 });
      }
      if (ticket.fromUser === claimer) {
        return Response.json({ error: "Cannot claim your own transfer" }, { status: 400 });
      }
      const updated = { ...ticket, toUser: claimer, status: "accepted", updatedAt: Date.now() };
      const next = list.slice();
      next[idx] = updated;
      await transferStore.setJSON(TRANSFERS_KEY, next);
      return Response.json({ ok: true, transfer: updated, albumSnapshot: updated.albumSnapshot });
    }

    return Response.json({ error: "Unknown transfers action" }, { status: 400 });
  }

  return new Response("Method Not Allowed", { status: 405 });
}

export default async (req) => handleTransfersRequest(req);
