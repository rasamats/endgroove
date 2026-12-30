function makeDiscogsTimeoutSignal(ms = 8000) {
  return (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function")
    ? AbortSignal.timeout(ms)
    : undefined;
}

import {
  CACHE_TTL_MS,
  hashCacheKey,
  normalizeCacheToken,
  openSharedCacheStore,
  readCacheEntry,
  writeCacheEntry
} from "./lib/cache.mjs";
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


async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function enrichMissingReleaseInfo({ artist = "", title = "", masterId = "", relHeaders = {}, current = {} } = {}) {
  const out = { ...current };
  const cleanTitle = String(out.title || title || "").trim();
  const cleanArtist = String(out.artist || artist || "").trim();
  const isGenericArtist = /^(various|various artists|v\/a|va|unknown|unknown artist|soundtrack|ost)$/i.test(cleanArtist);

  // 1. Discogs Master Release fallback for missing backCover / cover
  if ((!out.backCover || !out.cover) && masterId) {
    const master = await fetchJsonWithTimeout(
      `https://api.discogs.com/masters/${encodeURIComponent(String(masterId))}`,
      { headers: relHeaders },
      3000
    );
    if (master && Array.isArray(master.images)) {
      const mImgs = master.images
        .map(im => ({ type: String((im && im.type) || ""), uri: String((im && (im.uri || im.uri150)) || "") }))
        .filter(im => im.uri && !im.uri.includes("spacer.gif"));
      if (!out.cover && mImgs[0]) out.cover = mImgs[0].uri;
      if (!out.backCover) {
        const back = mImgs.find(im => im.type === "secondary" && im.uri !== out.cover)
          || mImgs.find(im => im.uri !== out.cover);
        if (back && back.uri) out.backCover = back.uri;
      }
    }
  }

  const needsArt = !out.backCover || !out.cover;
  const needsMeta = !out.year || !out.label || !out.catalogNo || !out.country;
  const needsTracks = !Array.isArray(out.tracks) || out.tracks.length === 0;

  // 2. MusicBrainz + Cover Art Archive fallback for back cover & missing release metadata
  if ((needsArt || needsMeta) && cleanTitle) {
    const mbQuery = (!isGenericArtist && cleanArtist)
      ? `release:"${cleanTitle}" AND artist:"${cleanArtist}"`
      : `release:"${cleanTitle}"`;
    const mbHeaders = { "User-Agent": USER_AGENT, "Accept": "application/json" };
    const mbData = await fetchJsonWithTimeout(
      `https://musicbrainz.org/ws/2/release/?query=${encodeURIComponent(mbQuery)}&fmt=json&limit=3`,
      { headers: mbHeaders },
      3200
    );
    const releases = mbData && Array.isArray(mbData.releases) ? mbData.releases : [];
    if (releases.length) {
      const top = releases[0];
      if (!out.year && top.date) {
        const ym = String(top.date).match(/^(\d{4})/);
        if (ym) out.year = ym[1];
      }
      if (!out.country && top.country) out.country = String(top.country);
      const labelInfo = Array.isArray(top["label-info"]) && top["label-info"][0] ? top["label-info"][0] : null;
      if (!out.label && labelInfo && labelInfo.label && labelInfo.label.name) {
        out.label = String(labelInfo.label.name);
      }
      if (!out.catalogNo && labelInfo && labelInfo["catalog-number"]) {
        out.catalogNo = String(labelInfo["catalog-number"]);
      }

      if (needsArt) {
        for (const rel of releases.slice(0, 2)) {
          if (!rel || !rel.id) continue;
          const caa = await fetchJsonWithTimeout(
            `https://coverartarchive.org/release/${encodeURIComponent(rel.id)}`,
            { headers: mbHeaders },
            3000
          );
          const imgs = caa && Array.isArray(caa.images) ? caa.images : [];
          if (!imgs.length) continue;
          if (!out.backCover) {
            const backImg = imgs.find(im => im && (im.back === true || (Array.isArray(im.types) && im.types.some(t => /^back$/i.test(t)))));
            if (backImg) {
              out.backCover = (backImg.thumbnails && (backImg.thumbnails["1200"] || backImg.thumbnails.large)) || backImg.image || "";
            }
          }
          if (!out.cover) {
            const frontImg = imgs.find(im => im && (im.front === true || (Array.isArray(im.types) && im.types.some(t => /^front$/i.test(t))))) || imgs[0];
            if (frontImg) {
              out.cover = (frontImg.thumbnails && (frontImg.thumbnails["1200"] || frontImg.thumbnails.large)) || frontImg.image || "";
            }
          }
          if (out.backCover && out.cover) break;
        }
      }
    }
  }

  // 3. iTunes Search/Lookup fallback for missing tracks, genre, year, or front cover
  if ((needsTracks || !out.cover || !out.genre || !out.year) && cleanTitle) {
    const term = (!isGenericArtist && cleanArtist) ? `${cleanArtist} ${cleanTitle}` : cleanTitle;
    const itData = await fetchJsonWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=album&limit=3`,
      {},
      2800
    );
    const hit = itData && Array.isArray(itData.results) && itData.results[0] ? itData.results[0] : null;
    if (hit) {
      if (!out.cover && hit.artworkUrl100) {
        out.cover = String(hit.artworkUrl100).replace(/100x100bb/i, "600x600bb");
      }
      if (!out.genre && hit.primaryGenreName) out.genre = String(hit.primaryGenreName);
      if (!out.year && hit.releaseDate) {
        const ym = String(hit.releaseDate).match(/^(\d{4})/);
        if (ym) out.year = ym[1];
      }
      if (needsTracks && hit.collectionId) {
        const lk = await fetchJsonWithTimeout(
          `https://itunes.apple.com/lookup?id=${encodeURIComponent(hit.collectionId)}&entity=song`,
          {},
          2800
        );
        const songs = lk && Array.isArray(lk.results) ? lk.results.filter(r => r.wrapperType === "track" && r.trackName) : [];
        if (songs.length) {
          out.tracks = songs.map((s, idx) => {
            const ms = Number(s.trackTimeMillis || 0);
            const mins = ms > 0 ? Math.floor(ms / 60000) : 0;
            const secs = ms > 0 ? Math.floor((ms % 60000) / 1000) : 0;
            return {
              side: String(s.trackNumber || idx + 1),
              title: String(s.trackName),
              length: ms > 0 ? `${mins}:${String(secs).padStart(2, "0")}` : ""
            };
          });
        }
      }
    }
  }

  return out;
}

export function extractDiscogsRateLimit(res) {
  if (!res || !res.headers || typeof res.headers.get !== "function") {
    return { limit: null, remaining: null, used: null };
  }
  const limit = Number(res.headers.get("x-discogs-ratelimit") || 0) || null;
  const remRaw = res.headers.get("x-discogs-ratelimit-remaining");
  const remaining = remRaw !== null && remRaw !== "" && Number.isFinite(Number(remRaw)) ? Number(remRaw) : null;
  const used = Number(res.headers.get("x-discogs-ratelimit-used") || 0) || null;
  return { limit, remaining, used };
}

export async function handleDiscogsRequest(req, options = {}) {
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
    mediaCondition,
    sleeveCondition,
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
  const makeFreshHeaders = (extra = {}) => {
    const h = {
      "User-Agent": USER_AGENT,
      "Accept": "application/vnd.discogs.v2.discogs+json",
      ...extra
    };
    const freshAuth = buildAuthHeader({ token, oauthToken, oauthTokenSecret });
    if (freshAuth) h["Authorization"] = freshAuth;
    return h;
  };

  try {
    if (action === "identity") {
      if (!authHeader) return Response.json({ error: "Missing Discogs credentials" }, { status: 400 });
      const res = await fetch("https://api.discogs.com/oauth/identity", { headers, signal: makeDiscogsTimeoutSignal(8000) });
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

      // Duplicate guard: check if this release is already in the user's Discogs collection before POSTing
      if (body.allowDuplicate !== true) {
        try {
          const checkRes = await fetch(
            `https://api.discogs.com/users/${u}/collection/releases/${rid}`,
            { method: "GET", headers: makeFreshHeaders(), signal: makeDiscogsTimeoutSignal(8000) }
          );
          if (checkRes.ok) {
            const checkData = await checkRes.json().catch(() => ({}));
            const existingCopies = Array.isArray(checkData.releases) ? checkData.releases : [];
            if (existingCopies.length > 0) {
              const firstCopy = existingCopies[0];
              return Response.json({
                ok: true,
                alreadyInCollection: true,
                instanceId: firstCopy.instance_id || null,
                resourceUrl: firstCopy.resource_url || "",
                existingCount: existingCopies.length
              });
            }
          }
        } catch {
          // If pre-check network fails transiently, fall through to POST safely
        }
      }

      const res = await fetch(
        `https://api.discogs.com/users/${u}/collection/folders/${fid}/releases/${rid}`,
        { method: "POST", headers: makeFreshHeaders(), signal: makeDiscogsTimeoutSignal(8000) }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return Response.json({ error: data.message || `Discogs add failed (${res.status})` }, { status: res.status });
      }
      return Response.json({
        ok: true,
        alreadyInCollection: false,
        instanceId: data.instance_id,
        resourceUrl: data.resource_url
      });
    }

    if (action === "remove") {
      if (!authHeader || !username || !releaseId) {
        return Response.json({ error: "Missing Discogs auth, username, or releaseId" }, { status: 400 });
      }
      const u = encodeURIComponent(username);
      const rid = encodeURIComponent(String(releaseId));
      let resolvedFolderId = Number(folderId) || 1;
      let resolvedInstanceId = instanceId ? String(instanceId).trim() : "";

      // Auto-lookup collection instance when instanceId isn't provided — NEVER guess if user owns multiple copies!
      if (!resolvedInstanceId) {
        const lookupRes = await fetch(
          `https://api.discogs.com/users/${u}/collection/releases/${rid}`,
          { headers: makeFreshHeaders(), signal: makeDiscogsTimeoutSignal(8000) }
        );
        if (!lookupRes.ok) {
          const errData = await lookupRes.json().catch(() => ({}));
          return Response.json({ error: errData.message || `Discogs collection lookup failed (${lookupRes.status})` }, { status: lookupRes.status });
        }
        const lookupData = await lookupRes.json().catch(() => ({}));
        const copies = Array.isArray(lookupData.releases) ? lookupData.releases : [];
        if (copies.length === 0) {
          return Response.json({ ok: true, alreadyRemoved: true, removedInstanceId: null });
        }
        if (copies.length > 1 && body.allowFirstCopyFallback !== true) {
          return Response.json({
            error: "Multiple copies of this release exist in your Discogs collection — specify exact instance_id to avoid deleting the wrong copy.",
            ambiguousCopies: copies.length
          }, { status: 409 });
        }
        const firstCopy = copies[0];
        resolvedInstanceId = String(firstCopy.instance_id || "");
        if (firstCopy.folder_id != null) resolvedFolderId = Number(firstCopy.folder_id) || 1;
        if (!resolvedInstanceId) {
          return Response.json({ error: "Could not resolve Discogs collection instance_id for this release" }, { status: 422 });
        }
      }

      const iid = encodeURIComponent(resolvedInstanceId);
      let res = await fetch(
        `https://api.discogs.com/users/${u}/collection/folders/${resolvedFolderId}/releases/${rid}/instances/${iid}`,
        { method: "DELETE", headers: makeFreshHeaders(), signal: makeDiscogsTimeoutSignal(8000) }
      );
      // If user moved this exact instance to another Discogs folder, look up its actual folder_id and retry once
      if (res.status === 404 && resolvedInstanceId) {
        try {
          const reLookup = await fetch(
            `https://api.discogs.com/users/${u}/collection/releases/${rid}`,
            { headers: makeFreshHeaders(), signal: makeDiscogsTimeoutSignal(8000) }
          );
          if (reLookup.ok) {
            const rlData = await reLookup.json().catch(() => ({}));
            const match = (Array.isArray(rlData.releases) ? rlData.releases : []).find(c => String(c?.instance_id || "") === resolvedInstanceId);
            if (match && match.folder_id != null && Number(match.folder_id) !== resolvedFolderId) {
              resolvedFolderId = Number(match.folder_id) || 1;
              res = await fetch(
                `https://api.discogs.com/users/${u}/collection/folders/${resolvedFolderId}/releases/${rid}/instances/${iid}`,
                { method: "DELETE", headers: makeFreshHeaders(), signal: makeDiscogsTimeoutSignal(8000) }
              );
            }
          }
        } catch {}
      }
      if (!res.ok && res.status !== 204) {
        const data = await res.json().catch(() => ({}));
        return Response.json({ error: data.message || `Discogs remove failed (${res.status})` }, { status: res.status });
      }
      return Response.json({ ok: true, removedInstanceId: resolvedInstanceId, folderId: resolvedFolderId });
    }

    if (action === "update_condition") {
      if (!username || !releaseId) {
        return Response.json({ error: "Missing username or releaseId" }, { status: 400 });
      }
      if (!authHeader) {
        return Response.json({ error: "Discogs sign-in required to update condition" }, { status: 401 });
      }
      const u = encodeURIComponent(username);
      const rid = encodeURIComponent(releaseId);
      const explicitFolderId = (body && body.folderId !== undefined && body.folderId !== null && body.folderId !== "" && Number(body.folderId) > 0) ? Number(body.folderId) : 0;
      let resolvedFolderId = explicitFolderId || 1;
      let resolvedInstanceId = instanceId ? String(instanceId).trim() : "";

      const lookupInstanceAndFolder = async () => {
        const lookupRes = await fetch(
          `https://api.discogs.com/users/${u}/collection/releases/${rid}`,
          { headers: makeFreshHeaders(), signal: makeDiscogsTimeoutSignal(8000) }
        );
        if (!lookupRes.ok) {
          const ld = await lookupRes.json().catch(() => ({}));
          return { error: ld.message || `Could not locate release in Discogs collection (${lookupRes.status})`, status: lookupRes.status };
        }
        const lookupData = await lookupRes.json().catch(() => ({}));
        const copies = Array.isArray(lookupData.releases) ? lookupData.releases : [];
        const matchedCopy = (resolvedInstanceId && copies.find(c => c && String(c.instance_id) === resolvedInstanceId)) || copies[0];
        if (!matchedCopy || !matchedCopy.instance_id) {
          return { error: "Record is not in your Discogs collection", status: 404 };
        }
        resolvedInstanceId = String(matchedCopy.instance_id);
        if (matchedCopy.folder_id != null) resolvedFolderId = Number(matchedCopy.folder_id) || 1;
        return { ok: true };
      };

      // Resolve folder_id & instance_id whenever either is missing so non-Uncategorized folders work
      if (!resolvedInstanceId || !explicitFolderId) {
        const looked = await lookupInstanceAndFolder();
        if (!looked.ok) {
          return Response.json({ error: looked.error }, { status: looked.status });
        }
      }

      const updates = [];
      if (typeof mediaCondition === "string" && mediaCondition.trim()) updates.push({ kind: "media", fieldId: 1, value: mediaCondition.trim() });
      if (typeof sleeveCondition === "string" && sleeveCondition.trim()) updates.push({ kind: "sleeve", fieldId: 2, value: sleeveCondition.trim() });
      if (!updates.length) {
        return Response.json({ error: "Provide mediaCondition or sleeveCondition" }, { status: 400 });
      }

      const matchDiscogsOption = (val, options) => {
        if (!Array.isArray(options) || !options.length) return val;
        const raw = String(val || "").trim();
        const exact = options.find(o => String(o).trim() === raw);
        if (exact) return exact;
        const lower = raw.toLowerCase();
        const ci = options.find(o => String(o).trim().toLowerCase() === lower);
        if (ci) return ci;
        const parenMatch = raw.match(/\(([^)]+)\)/);
        const token = (parenMatch ? parenMatch[1] : raw).toLowerCase();
        const partial = options.find(o => {
          const ol = String(o).toLowerCase();
          return ol.includes(`(${token})`) || ol.includes(token);
        });
        return partial || raw;
      };

      const resolveCustomFieldIds = async () => {
        try {
          const fieldsRes = await fetch(`https://api.discogs.com/users/${u}/collection/fields`, { headers: makeFreshHeaders(), signal: makeDiscogsTimeoutSignal(8000) });
          if (!fieldsRes.ok) return null;
          const fieldsData = await fieldsRes.json().catch(() => ({}));
          const fields = Array.isArray(fieldsData.fields) ? fieldsData.fields : [];
          const out = {};
          for (const f of fields) {
            const name = String((f && f.name) || "").toLowerCase();
            if (name.includes("media") && f.id) {
              out.media = Number(f.id);
              if (Array.isArray(f.options)) out.mediaOptions = f.options;
            }
            if (name.includes("sleeve") && f.id) {
              out.sleeve = Number(f.id);
              if (Array.isArray(f.options)) out.sleeveOptions = f.options;
            }
          }
          return out;
        } catch {
          return null;
        }
      };

      let retriedLookup = false;
      let customFields = null;
      const results = [];
      for (const upd of updates) {
        let targetFieldId = (customFields && customFields[upd.kind]) || upd.fieldId;
        let targetValue = upd.value;
        const postField = (fid, val) => fetch(
          `https://api.discogs.com/users/${u}/collection/folders/${resolvedFolderId}/releases/${rid}/instances/${encodeURIComponent(resolvedInstanceId)}/fields/${fid}`,
          {
            method: "POST",
            headers: makeFreshHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ value: val }),
            signal: makeDiscogsTimeoutSignal(8000)
          }
        );

        let fRes = await postField(targetFieldId, targetValue);
        if (fRes.status === 404 && !retriedLookup) {
          retriedLookup = true;
          const looked = await lookupInstanceAndFolder();
          if (looked.ok) {
            fRes = await postField(targetFieldId, targetValue);
          }
        }
        if ((fRes.status === 404 || fRes.status === 422 || fRes.status === 400) && !customFields) {
          customFields = await resolveCustomFieldIds();
          if (customFields) {
            const nextFid = customFields[upd.kind] || targetFieldId;
            const opts = customFields[`${upd.kind}Options`];
            const nextVal = matchDiscogsOption(targetValue, opts);
            if (nextFid !== targetFieldId || nextVal !== targetValue) {
              targetFieldId = nextFid;
              targetValue = nextVal;
              fRes = await postField(targetFieldId, targetValue);
            }
          }
        }
        if (!fRes.ok) {
          const fd = await fRes.json().catch(() => ({}));
          return Response.json({ error: fd.message || `Discogs condition update failed (${fRes.status})` }, { status: fRes.status });
        }
        results.push({ fieldId: targetFieldId, value: targetValue });
      }
      return Response.json({
        ok: true,
        instanceId: resolvedInstanceId,
        folderId: resolvedFolderId,
        updated: results
      });
    }

    if (action === "import") {
      if (!username) {
        return Response.json({ error: "Missing Discogs username" }, { status: 400 });
      }
      const u = encodeURIComponent(username);
      const p = Math.max(1, Number(page) || 1);
      const pp = Math.min(100, Math.max(1, Number(perPage) || 100));
      const importHeaders = { ...headers };
      if (!importHeaders["Authorization"]) {
        const ck = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
        const cs = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();
        if (ck && cs) importHeaders["Authorization"] = `Discogs key=${ck}, secret=${cs}`;
      }

      const targetUrl = `https://api.discogs.com/users/${u}/collection/folders/0/releases?per_page=${pp}&page=${p}&sort=added&sort_order=desc`;
      let res = null;
      let retryAfterSec = 0;
      for (let attempt = 0; attempt < 3; attempt++) {
        res = await fetch(targetUrl, { headers: importHeaders, signal: makeDiscogsTimeoutSignal(8000) });
        if (res.status !== 429) break;
        const raHdr = Number(res.headers.get("retry-after") || res.headers.get("Retry-After") || 0);
        retryAfterSec = Number.isFinite(raHdr) && raHdr > 0 ? raHdr : (attempt + 1) * 1.5;
        // Only sleep inline when wait fits comfortably inside serverless timeout; otherwise return 429 + retryAfter to client
        if (attempt < 2 && retryAfterSec <= 3.5) {
          await new Promise(r => setTimeout(r, Math.round(retryAfterSec * 1000)));
          continue;
        }
        break;
      }

      const rlLimit = Number(res.headers.get("x-discogs-ratelimit") || 0) || null;
      const rlRemainingRaw = res.headers.get("x-discogs-ratelimit-remaining");
      const rlRemaining = rlRemainingRaw !== null && rlRemainingRaw !== "" && Number.isFinite(Number(rlRemainingRaw))
        ? Number(rlRemainingRaw)
        : null;
      const rlUsed = Number(res.headers.get("x-discogs-ratelimit-used") || 0) || null;

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = (res.status === 401 || res.status === 403)
          ? "Collection is private—sign in with Discogs to import."
          : (res.status === 404
              ? `Discogs user "${username}" not found.`
              : (res.status === 429
                  ? "Discogs rate limit reached — pausing briefly before continuing."
                  : (data.message || `Discogs import failed (${res.status})`)));
        return Response.json(
          { error: msg, retryAfter: res.status === 429 ? (retryAfterSec || 5) : undefined },
          { status: res.status }
        );
      }
      const allReleases = Array.isArray(data.releases) ? data.releases : [];
      const isIncremental = Boolean(body && body.incremental);
      const knownSet = new Set(
        Array.isArray(body && body.knownInstanceIds)
          ? body.knownInstanceIds.map(v => String(v || "").trim()).filter(Boolean)
          : []
      );
      let releases = allReleases;
      let stoppedEarly = false;
      if (isIncremental && knownSet.size > 0) {
        releases = [];
        for (const rel of allReleases) {
          const instId = String(rel?.instance_id || "").trim();
          if (instId && knownSet.has(instId)) {
            stoppedEarly = true;
            break;
          }
          releases.push(rel);
        }
      }
      return Response.json({
        ok: true,
        pagination: data.pagination,
        releases,
        stoppedEarly,
        rateLimit: { limit: rlLimit, remaining: rlRemaining, used: rlUsed }
      });
    }

    if (action === "wantlist_add") {
      if (!authHeader || !username || !releaseId) {
        return Response.json({ error: "Missing Discogs auth, username, or releaseId" }, { status: 400 });
      }
      const u = encodeURIComponent(username);
      const rid = encodeURIComponent(String(releaseId));
      const putBody = {};
      if (body && typeof body.notes === "string" && body.notes.trim()) {
        putBody.notes = body.notes.trim().slice(0, 250);
      }
      const res = await fetch(
        `https://api.discogs.com/users/${u}/wants/${rid}`,
        {
          method: "PUT",
          headers: makeFreshHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(putBody),
          signal: makeDiscogsTimeoutSignal(8000)
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return Response.json({ error: data.message || `Discogs wantlist add failed (${res.status})` }, { status: res.status });
      }
      return Response.json({ ok: true, id: data.id || Number(releaseId) || releaseId, notes: data.notes || putBody.notes || "", rateLimit: extractDiscogsRateLimit(res) });
    }

    if (action === "wantlist_remove") {
      if (!authHeader || !username || !releaseId) {
        return Response.json({ error: "Missing Discogs auth, username, or releaseId" }, { status: 400 });
      }
      const u = encodeURIComponent(username);
      const rid = encodeURIComponent(String(releaseId));
      const res = await fetch(
        `https://api.discogs.com/users/${u}/wants/${rid}`,
        { method: "DELETE", headers: makeFreshHeaders(), signal: makeDiscogsTimeoutSignal(8000) }
      );
      if (!res.ok && res.status !== 404) {
        const data = await res.json().catch(() => ({}));
        return Response.json({ error: data.message || `Discogs wantlist remove failed (${res.status})` }, { status: res.status });
      }
      return Response.json({ ok: true, removed: true });
    }

    if (action === "wantlist_import") {
      if (!authHeader || !username) {
        return Response.json({ error: "Missing Discogs auth or username" }, { status: 400 });
      }
      const u = encodeURIComponent(username);
      const res = await fetch(
        `https://api.discogs.com/users/${u}/wants?page=${Number(page) || 1}&per_page=${Math.min(Number(perPage) || 100, 100)}&sort=added&sort_order=desc`,
        { headers: makeFreshHeaders(), signal: makeDiscogsTimeoutSignal(8000) }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return Response.json({ error: data.message || `Discogs wantlist import failed (${res.status})` }, { status: res.status });
      }
      const wants = Array.isArray(data.wants) ? data.wants : [];
      const items = wants.map((w) => {
        const info = w.basic_information || {};
        const artists = Array.isArray(info.artists) ? info.artists.map((a) => String(a.name || "").replace(/\s*\(\d+\)$/, "")).filter(Boolean).join(", ") : "Unknown Artist";
        const labels = Array.isArray(info.labels) && info.labels[0] ? info.labels[0] : {};
        return {
          id: `discogs-${w.id}`,
          releaseId: w.id,
          title: info.title || "Untitled",
          artist: artists,
          year: info.year ? String(info.year) : "",
          label: labels.name || "",
          catalogNo: labels.catno || "",
          genre: (Array.isArray(info.genres) && info.genres[0]) || (Array.isArray(info.styles) && info.styles[0]) || "Vinyl",
          coverUrl: info.cover_image || info.thumb || "",
          notes: w.notes || "",
          dateAdded: w.date_added || ""
        };
      });
      return Response.json({
        ok: true,
        items,
        pagination: data.pagination || { page: 1, pages: 1, items: items.length }
      });
    }

    if (action === "suggest") {
      const field = String(body.field || "query").toLowerCase();
      const q = String(body.query || "").trim();
      if (q.length < 2) {
        return Response.json({ ok: true, suggestions: [] });
      }
      const searchHeaders = { ...headers };
      if (!searchHeaders["Authorization"]) {
        const ck = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
        const cs = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();
        if (ck && cs) searchHeaders["Authorization"] = `Discogs key=${ck}, secret=${cs}`;
      }
      const params = new URLSearchParams({ q, per_page: "8" });
      if (field === "artist") {
        params.set("type", "artist");
      } else if (field === "label") {
        params.set("type", "label");
      } else {
        params.set("type", "release");
        params.set("format", "vinyl");
      }

      const res = await fetch(`https://api.discogs.com/database/search?${params.toString()}`, { headers: searchHeaders, signal: makeDiscogsTimeoutSignal(8000) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return Response.json({ ok: true, suggestions: [] });
      }

      const seen = new Set();
      const suggestions = [];
      for (const r of data.results || []) {
        if (field === "artist" || field === "label") {
          const clean = String(r.title || "").replace(/\s*\(\d+\)$/, "").trim();
          const key = clean.toLowerCase();
          if (clean && !seen.has(key)) {
            seen.add(key);
            suggestions.push({
              value: clean,
              sublabel: field === "artist" ? "Discogs artist" : "Discogs label",
              source: "discogs"
            });
          }
        } else {
          const fullTitle = String(r.title || "").trim();
          const parts = fullTitle.split(" - ");
          const parsedArtist = parts.length > 1 ? parts[0].replace(/\s*\(\d+\)$/, "").trim() : "";
          const parsedTitle = parts.length > 1 ? parts.slice(1).join(" - ").trim() : fullTitle;
          const key = `${parsedTitle.toLowerCase()}|${parsedArtist.toLowerCase()}`;
          if (parsedTitle && !seen.has(key)) {
            seen.add(key);
            suggestions.push({
              value: parsedTitle,
              artist: parsedArtist,
              sublabel: [parsedArtist, r.year ? String(r.year) : "", Array.isArray(r.label) && r.label[0] ? r.label[0] : ""].filter(Boolean).join(" · "),
              source: "discogs"
            });
          }
        }
        if (suggestions.length >= 6) break;
      }
      return Response.json({ ok: true, suggestions });
    }

    if (action === "search") {
      const q = String(body.query || "").trim();
      const barcode = String(body.barcode || "").replace(/[^0-9]/g, "").trim();
      const artist = String(body.artist || "").trim();
      const genre = String(body.genre || "").trim();
      const year = String(body.year || "").trim();
      const label = String(body.label || "").trim();
      const country = String(body.country || "").trim();
      const catno = String(body.catno || "").trim();

      if (!q && !barcode && !artist && !genre && !year && !label && !country && !catno) {
        return Response.json({ error: "Missing search criteria" }, { status: 400 });
      }
      const searchHeaders = { ...headers };
      if (!searchHeaders["Authorization"]) {
        const ck = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
        const cs = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();
        if (ck && cs) searchHeaders["Authorization"] = `Discogs key=${ck}, secret=${cs}`;
      }

      const params = new URLSearchParams();
      if (barcode) params.set("barcode", barcode);
      else if (q) params.set("q", q);
      if (artist) params.set("artist", artist);
      if (genre) params.set("genre", genre);
      if (year) params.set("year", year);
      if (label) params.set("label", label);
      if (country) params.set("country", country);
      if (catno) params.set("catno", catno);
      params.set("type", "release");
      params.set("format", "vinyl");
      params.set("per_page", "12");

      const forceRefresh = Boolean(body.forceRefresh);
      const searchCacheKey = `discogs:search:v1:${hashCacheKey(params.toString())}`;
      const cacheStore = await openSharedCacheStore(req.url, options.cacheStore || null);
      if (!forceRefresh) {
        const hit = await readCacheEntry(cacheStore, searchCacheKey, { useMemoryL1: !options.cacheStore });
        if (hit.hit && hit.value && Array.isArray(hit.value.results)) {
          return Response.json({ ...hit.value, cached: true, cachedAt: hit.cachedAt });
        }
      }

      let res = await fetch(`https://api.discogs.com/database/search?${params.toString()}`, { headers: searchHeaders, signal: makeDiscogsTimeoutSignal(8000) });
      let data = await res.json().catch(() => ({}));

      if (res.ok && barcode && (!data.results || data.results.length === 0)) {
        const fallbackParams = new URLSearchParams({ q: barcode, type: "release", format: "vinyl", per_page: "12" });
        const fbRes = await fetch(`https://api.discogs.com/database/search?${fallbackParams.toString()}`, { headers: searchHeaders, signal: makeDiscogsTimeoutSignal(8000) });
        if (fbRes.ok) {
          res = fbRes;
          data = await fbRes.json().catch(() => ({}));
        }
      }

      if (!res.ok) {
        return Response.json({ error: data.message || `Discogs search failed (${res.status})` }, { status: res.status });
      }
      const results = (data.results || []).map(r => {
        const fullTitle = String(r.title || "");
        const parts = fullTitle.split(" - ");
        const parsedArtist = parts.length > 1 ? parts[0].trim() : "Unknown Artist";
        const parsedTitle = parts.length > 1 ? parts.slice(1).join(" - ").trim() : fullTitle;
        return {
          id: `discogs-${r.id}`,
          releaseId: String(r.id || ""),
          masterId: r.master_id ? String(r.master_id) : "",
          artist: parsedArtist,
          title: parsedTitle,
          year: r.year ? String(r.year) : "Unknown",
          country: r.country || "",
          label: Array.isArray(r.label) && r.label[0] ? r.label[0] : "Vinyl LP",
          catno: r.catno && r.catno !== "none" ? r.catno : "",
          format: Array.isArray(r.format) ? r.format.join(", ") : "Vinyl, LP",
          genre: Array.isArray(r.genre) ? r.genre.slice(0, 2).join(" · ") : "Vinyl",
          cover: r.cover_image && !r.cover_image.includes("spacer.gif") ? r.cover_image : (r.thumb || "")
        };
      });
      const payload = { ok: true, results };
      if (results.length > 0) {
        await writeCacheEntry(cacheStore, searchCacheKey, payload, { ttlMs: CACHE_TTL_MS.DISCOGS_SEARCH, useMemoryL1: !options.cacheStore });
      }
      return Response.json({ ...payload, cached: false });
    }

    if (action === "release") {
      const reqArtist = String(body.artist || "").trim();
      const reqTitle = String(body.title || "").trim();
      if (!releaseId && !reqTitle && !reqArtist) {
        return Response.json({ error: "Missing releaseId" }, { status: 400 });
      }
      const forceRefresh = Boolean(body.forceRefresh);
      const relCacheKey = `discogs:release:v1:${releaseId ? `r-${String(releaseId).trim()}` : hashCacheKey(normalizeCacheToken(reqArtist), normalizeCacheToken(reqTitle))}`;
      const cacheStore = await openSharedCacheStore(req.url, options.cacheStore || null);
      if (!forceRefresh) {
        const hit = await readCacheEntry(cacheStore, relCacheKey, { useMemoryL1: !options.cacheStore });
        if (hit.hit && hit.value && hit.value.ok) {
          return Response.json({ ...hit.value, cached: true, cachedAt: hit.cachedAt });
        }
      }
      const relHeaders = { ...headers };
      if (!relHeaders["Authorization"]) {
        const ck = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
        const cs = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();
        if (ck && cs) relHeaders["Authorization"] = `Discogs key=${ck}, secret=${cs}`;
      }
      let baseRelease = {
        title: reqTitle,
        artist: reqArtist,
        year: "",
        label: "",
        catalogNo: "",
        genre: "",
        cover: "",
        backCover: "",
        images: [],
        masterId: "",
        tracks: [],
        personnel: [],
        country: "",
        released: "",
        notes: "",
        identifiers: [],
        lowestPrice: "",
        numForSale: 0,
        communityRating: null
      };
      if (releaseId) {
        const res = await fetch(
          `https://api.discogs.com/releases/${encodeURIComponent(String(releaseId))}`,
          { headers: relHeaders, signal: makeDiscogsTimeoutSignal(8000) }
        );
        const d = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (!reqTitle && !reqArtist) {
            return Response.json({ error: d.message || `Discogs release lookup failed (${res.status})` }, { status: res.status });
          }
        } else {
          const relImages = Array.isArray(d.images)
            ? d.images
                .map(im => ({ type: String(im && im.type || ""), uri: String((im && (im.uri || im.uri150)) || "") }))
                .filter(im => im.uri && !im.uri.includes("spacer.gif"))
            : [];
          const firstImage = relImages[0] ? relImages[0].uri : "";
          const relCover = firstImage || (d.thumb && !String(d.thumb).includes("spacer.gif") ? d.thumb : "");
          const backImageObj = relImages.find(im => im.type === "secondary" && im.uri !== relCover)
            || relImages.find(im => im.uri !== relCover)
            || null;
          const relBackCover = backImageObj ? backImageObj.uri : "";
          const relArtists = Array.isArray(d.artists) && d.artists.length
            ? d.artists.map(a => String(a.name || "").replace(/\s*\(\d+\)$/, "")).join(", ")
            : "";
          const relFirstLabel = Array.isArray(d.labels) && d.labels[0] ? d.labels[0] : {};
          const relGenres = [].concat(Array.isArray(d.genres) ? d.genres : []).concat(Array.isArray(d.styles) ? d.styles : []);
          baseRelease = {
            title: d.title || reqTitle,
            artist: relArtists || reqArtist,
            year: d.year ? String(d.year) : "",
            label: relFirstLabel.name || "",
            catalogNo: relFirstLabel.catno && relFirstLabel.catno !== "none" ? relFirstLabel.catno : "",
            genre: relGenres.slice(0, 2).join(" · "),
            cover: relCover,
            backCover: relBackCover,
            images: relImages.slice(0, 6).map(im => im.uri),
            masterId: d.master_id ? String(d.master_id) : "",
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
            identifiers: (() => {
              const seen = new Set();
              const out = [];
              for (const id of (d.identifiers || [])) {
                if (!id || !id.value) continue;
                const val = String(id.value).trim();
                const type = String(id.type || "Identifier").trim();
                const desc = String(id.description || "").trim();
                const label = desc ? `${type} (${desc}): ${val}` : `${type}: ${val}`;
                const key = label.toLowerCase();
                if (seen.has(key)) continue;
                seen.add(key);
                out.push(label);
                if (out.length >= 8) break;
              }
              return out;
            })(),
            lowestPrice: d.lowest_price != null ? `$${Number(d.lowest_price).toFixed(2)}` : "",
            numForSale: d.num_for_sale || 0,
            communityRating: d.community && d.community.rating ? d.community.rating.average : null
          };
        }
      }

      const needsFallback = !baseRelease.backCover || !baseRelease.cover || !baseRelease.year || !baseRelease.label || !baseRelease.tracks.length;
      if (needsFallback && (baseRelease.title || baseRelease.artist || baseRelease.masterId)) {
        baseRelease = await enrichMissingReleaseInfo({
          artist: baseRelease.artist || reqArtist,
          title: baseRelease.title || reqTitle,
          masterId: baseRelease.masterId,
          relHeaders,
          current: baseRelease
        });
      }

      const relPayload = { ok: true, release: baseRelease };
      if (baseRelease.title || baseRelease.tracks.length > 0) {
        await writeCacheEntry(cacheStore, relCacheKey, relPayload, { ttlMs: CACHE_TTL_MS.DISCOGS_RELEASE, useMemoryL1: !options.cacheStore });
      }
      return Response.json({ ...relPayload, cached: false });
    }

    if (action === "master_main_release") {
      const masterId = String(body.masterId || body.master_id || "").trim();
      if (!masterId) {
        return Response.json({ error: "Missing masterId" }, { status: 400 });
      }
      const forceRefresh = Boolean(body.forceRefresh);
      const mmCacheKey = `discogs:master_main_release:v1:${masterId}`;
      const cacheStore = await openSharedCacheStore(req.url, options.cacheStore || null);
      if (!forceRefresh) {
        const hit = await readCacheEntry(cacheStore, mmCacheKey, { useMemoryL1: !options.cacheStore });
        if (hit.hit && hit.value && hit.value.ok) {
          return Response.json({ ...hit.value, cached: true, cachedAt: hit.cachedAt });
        }
      }
      const mmHeaders = { ...headers };
      if (!mmHeaders["Authorization"]) {
        const ck = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
        const cs = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();
        if (ck && cs) mmHeaders["Authorization"] = `Discogs key=${ck}, secret=${cs}`;
      }
      const mmSignal = (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") ? AbortSignal.timeout(8000) : undefined;
      const masterRes = await fetch(`https://api.discogs.com/masters/${encodeURIComponent(masterId)}`, { headers: mmHeaders, signal: mmSignal });
      const rlRemaining = masterRes.headers && masterRes.headers.get ? Number(masterRes.headers.get("X-Discogs-Ratelimit-Remaining")) : null;
      const retryAfterSec = masterRes.headers && masterRes.headers.get ? Number(masterRes.headers.get("Retry-After")) : null;
      if (!masterRes.ok) {
        return Response.json({ ok: false, error: `Master lookup failed (${masterRes.status})`, rateLimit: { remaining: Number.isFinite(rlRemaining) ? rlRemaining : null, retryAfterSec: Number.isFinite(retryAfterSec) ? retryAfterSec : null } }, { status: masterRes.status });
      }
      const masterData = await masterRes.json().catch(() => ({}));
      const mainReleaseId = String(masterData.main_release || "").trim();
      let releaseData = null;
      let priceStats = null;
      let finalRemaining = Number.isFinite(rlRemaining) ? rlRemaining : null;
      if (mainReleaseId) {
        const relSignal = (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") ? AbortSignal.timeout(8000) : undefined;
        const relRes = await fetch(`https://api.discogs.com/releases/${encodeURIComponent(mainReleaseId)}`, { headers: mmHeaders, signal: relSignal });
        const relRem = relRes.headers && relRes.headers.get ? Number(relRes.headers.get("X-Discogs-Ratelimit-Remaining")) : null;
        if (Number.isFinite(relRem)) finalRemaining = relRem;
        if (relRes.ok) {
          const rj = await relRes.json().catch(() => ({}));
          const lowest = Number(rj.lowest_price) || null;
          releaseData = {
            releaseId: mainReleaseId,
            title: rj.title || masterData.title || "",
            year: String(rj.year || masterData.year || ""),
            country: rj.country || "",
            label: Array.isArray(rj.labels) && rj.labels[0] ? rj.labels[0].name : "",
            catno: Array.isArray(rj.labels) && rj.labels[0] ? rj.labels[0].catno : "",
            cover: (Array.isArray(rj.images) && rj.images[0] && (rj.images[0].uri || rj.images[0].uri150)) || (Array.isArray(masterData.images) && masterData.images[0] && masterData.images[0].uri) || "",
            lowestPrice: lowest
          };
          if (lowest) {
            priceStats = { low: Math.round(lowest), median: null, high: null, source: "discogs_lowest_listing" };
          }
        }
      }
      const resultPayload = {
        ok: true,
        masterId,
        mainReleaseId,
        release: releaseData,
        priceStats,
        rateLimit: { remaining: finalRemaining }
      };
      await writeCacheEntry(cacheStore, mmCacheKey, resultPayload, { ttlMs: 1000 * 60 * 60 * 12, useMemoryL1: !options.cacheStore });
      return Response.json(resultPayload);
    }

    if (action === "master_versions") {
      const masterId = String(body.masterId || body.master_id || "").trim();
      if (!masterId) {
        return Response.json({ error: "Missing masterId" }, { status: 400 });
      }
      const forceRefresh = Boolean(body.forceRefresh);
      const formatFilter = String(body.format || "Vinyl").trim() || "Vinyl";
      const page = Math.max(1, Number(body.page) || 1);
      const perPage = Math.min(100, Math.max(1, Number(body.perPage || body.per_page) || 100));
      const mvCacheKey = `discogs:master_versions:v1:${masterId}:${normalizeCacheToken(formatFilter)}:p${page}`;
      const cacheStore = await openSharedCacheStore(req.url, options.cacheStore || null);
      if (!forceRefresh) {
        const hit = await readCacheEntry(cacheStore, mvCacheKey, { useMemoryL1: !options.cacheStore });
        if (hit.hit && hit.value && hit.value.ok) {
          return Response.json({ ...hit.value, cached: true, cachedAt: hit.cachedAt });
        }
      }
      const mvHeaders = { ...headers };
      if (!mvHeaders["Authorization"]) {
        const ck = (process.env.DISCOGS_CONSUMER_KEY || "").trim();
        const cs = (process.env.DISCOGS_CONSUMER_SECRET || "").trim();
        if (ck && cs) mvHeaders["Authorization"] = `Discogs key=${ck}, secret=${cs}`;
      }
      const url = `https://api.discogs.com/masters/${encodeURIComponent(masterId)}/versions?format=${encodeURIComponent(formatFilter)}&per_page=${perPage}&page=${page}`;
      const mvSignal = (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") ? AbortSignal.timeout(8000) : undefined;
      const res = await fetch(url, { headers: mvHeaders, signal: mvSignal });
      const rateLimit = extractDiscogsRateLimit(res);
      const mvRetryAfter = res.headers && res.headers.get ? Number(res.headers.get("Retry-After")) : null;
      if (Number.isFinite(mvRetryAfter) && mvRetryAfter > 0 && rateLimit) rateLimit.retryAfterSec = mvRetryAfter;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return Response.json(
          { error: data.message || `Discogs master versions lookup failed (${res.status})`, rateLimit },
          { status: res.status }
        );
      }
      const rawVersions = Array.isArray(data.versions) ? data.versions : [];
      const versions = rawVersions.map((v) => {
        const fmt = String(v.format || "");
        const majorFormats = Array.isArray(v.major_formats) ? v.major_formats : [];
        const yearStr = v.released ? String(v.released).slice(0, 4) : "";
        const yearNum = /^\d{4}$/.test(yearStr) ? Number(yearStr) : null;
        const decade = yearNum ? `${Math.floor(yearNum / 10) * 10}s` : "";
        const fmtLower = fmt.toLowerCase();
        const channels = fmtLower.includes("mono")
          ? "Mono"
          : fmtLower.includes("stereo")
          ? "Stereo"
          : fmtLower.includes("quad")
          ? "Quad"
          : "";
        const pressingType = fmtLower.includes("reissue") || fmtLower.includes("repress")
          ? "Reissue"
          : fmtLower.includes("promo")
          ? "Promo"
          : fmtLower.includes("club")
          ? "Club"
          : fmtLower.includes("180g") || fmtLower.includes("180 g")
          ? "180g"
          : fmtLower.includes("limited")
          ? "Limited"
          : "Original / Standard";
        return {
          id: String(v.id || ""),
          releaseId: String(v.id || ""),
          masterId,
          title: String(v.title || ""),
          year: yearStr,
          decade,
          country: String(v.country || "").trim(),
          label: String(v.label || "").trim(),
          catno: String(v.catno && v.catno !== "none" ? v.catno : "").trim(),
          format: fmt,
          majorFormats,
          channels,
          pressingType,
          thumb: v.thumb && !String(v.thumb).includes("spacer.gif") ? String(v.thumb) : "",
          stats: v.stats || null,
          hydrated: false,
          runouts: [],
          notes: "",
          medianPrice: null
        };
      });
      const payload = {
        ok: true,
        masterId,
        format: formatFilter,
        pagination: data.pagination || { page, pages: 1, items: versions.length },
        versions,
        rateLimit
      };
      await writeCacheEntry(cacheStore, mvCacheKey, payload, { ttlMs: CACHE_TTL_MS.DISCOGS_RELEASE, useMemoryL1: !options.cacheStore });
      return Response.json({ ...payload, cached: false });
    }

    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    return Response.json({ error: err.message || "Discogs proxy error" }, { status: 502 });
  }
};

export default async (req) => handleDiscogsRequest(req);
