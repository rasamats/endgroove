import {handleAuthRequest} from "./auth.mjs";
import {visitorProfile} from "./lib/social-safety.mjs";
import { openScopedBlobStore } from "./lib/blob-store.mjs";

const DIRECTORY_KEY = "_public_directory";

async function verifyOwner(req) {
  const token=req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if(!token||![2,3].includes(token.split(".").length))return null;
  if(token.split(".").length===2 && !process.env.AUTH_SESSION_SECRET && (process.env.NETLIFY_SITE_ID || !process.env.DISCOGS_CONSUMER_SECRET))return null;
  const result=await handleAuthRequest(new Request(new URL("/.netlify/functions/auth",req.url),{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"me",token})
  }));
  return result.ok?(await result.json()).user:null;
}
export async function handleShelfRequest(req, { store: injectedStore, storeFactory = null, verify=verifyOwner } = {}) {
  const url = new URL(req.url);
  const rawUser = url.searchParams.get("user") || "";
  const isPublicLookup = url.searchParams.get("public") === "1";
  const user = rawUser.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 28);

  if (!user || user===DIRECTORY_KEY || Object.hasOwn(Object.prototype,user)) {
    return Response.json({ error: "Missing user identifier" }, { status: 400 });
  }

  if(!["GET","POST"].includes(req.method))return new Response("Method Not Allowed",{status:405});
  const visitor=req.method==="GET"&&isPublicLookup;
  const owner=visitor?null:await verify(req);
  if(!visitor){
    if(!owner?.id)return Response.json({error:"Sign in to sync your shelf."},{status:401});
    if(String(owner.handle||"").toLowerCase()!==user)return Response.json({error:"Account mismatch."},{status:403});
  }
  const store = await openScopedBlobStore("endgroove-shelves", { reqUrl: req.url, injectedStore, storeFactory });

  const existing=await store.get(user,{type:"json",consistency:"strong"});
  if(!visitor&&existing?.ownerId&&existing.ownerId!==owner.id)return Response.json({error:"Check your account."},{status:403});
  if (req.method === "GET") {
    if (isPublicLookup) {
      if (existing?.profilePublic !== true) {
        return Response.json({ error: "This profile is private.", isPrivate: true }, { status: 403 });
      }
      return Response.json(visitorProfile(existing,user), {headers:{"Cache-Control":"no-store"}});
    }
    return Response.json(existing || null,{headers:{"Cache-Control":"private, no-store"}});
  }

  if (req.method === "POST") {
    const body = await req.json().catch(()=>null);
    if(!Array.isArray(body?.crateIds))return Response.json({error:"Check your shelf."},{status:400});
    const crateIds = Array.isArray(body.crateIds) ? body.crateIds : [];
    const crates = Array.isArray(body.crates) ? body.crates : [];
    const importedAlbums = body.importedAlbums && typeof body.importedAlbums === "object" ? body.importedAlbums : {};
    const nickname = String(body.nickname || "").trim().slice(0, 40);
    const avatarUrl = String(body.avatarUrl || "").trim().slice(0, 260000);
    const payload = {
      username: user,
      ownerId:owner.id,
      nickname: nickname || user,
      avatarUrl,
      profilePublic: body.profilePublic === true,
      allowQuestions: body.profilePublic === true && body.allowQuestions === true,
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
    const saved=await store.setJSON(user,payload,!existing?{onlyIfNew:true}:{});
    if(saved?.modified===false)return Response.json({error:"Shelf has changed. Reload and retry."},{status:409});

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

    return Response.json({ ok: true, ...payload });
  }

  return new Response("Method Not Allowed", { status: 405 });
};

export default async (req) => handleShelfRequest(req);
