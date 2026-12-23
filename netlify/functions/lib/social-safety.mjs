import crypto from "node:crypto";
import { handleAuthRequest } from "../auth.mjs";

const read = {type:"json",consistency:"strong"};
const handle = s => (typeof s === "string" && /^[a-z0-9._-]{1,28}$/i.test(s) && s !== "_public_directory") ? s.toLowerCase() : "";
const list = a => Array.isArray(a) ? a : [];
const reply = (body,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const pick = (obj,fields) => Object.fromEntries(fields.filter(k=>Object.hasOwn(obj,k)).map(k=>[k,obj[k]]));

// Only the current public shelf belongs in a visitor response. Older shelves
// can also contain records opened in search, notes and private copy metadata.
export function visitorProfile(existing, user) {
  const crateIds = list(existing.crateIds).filter(id=>typeof id==="string");
  const onShelf = new Set(crateIds);
  const scoped = obj=>Object.fromEntries(Object.entries(obj || {}).filter(([id])=>onShelf.has(id)));
  const importedAlbums = scoped(existing.importedAlbums);
  for (const [id,raw] of Object.entries(importedAlbums)) {
    const row = raw || {};
    importedAlbums[id] = {
      ...pick(row, ["id","title","artist","year","label","catalogNo","country","genre","formats","format","discogsReleaseId",
        "isDiscogsImport","pressingUnconfirmed","runtime"]),
      cover:/^https?:\/\//i.test(row.cover || "") ? row.cover : "",
      discogs:pick(row.discogs || {},["releaseId","masterId"]),
      pressing:pick(row.pressing || {},["editionName","catalog","format","country","matrixValues","runoutMatrix","runoutSample","matrixRunout","plants"])
    };
  }
  return {
    username:existing.username || user, nickname:existing.nickname || existing.username || user, avatarUrl:existing.avatarUrl || "",
    profilePublic:true, crateIds, importedAlbums, crates:list(existing.crates).filter(Boolean).map(c=>pick(c,["id","name","color"])),
    albumCrateMap:scoped(existing.albumCrateMap),albumRatings:scoped(existing.albumRatings),updatedAt:existing.updatedAt || null
  };
}

export const safetyActions = new Set(["reportcontent","blockuser","unblockuser","getblockedusers","followers"]);

export async function safetyRequest(req,body,shelfStore,feedStore,storeFactory) {
  const token = req.headers.get("Authorization");
  if (!token?.startsWith("Bearer ")) return reply({error:"Sign in again."},401);
  // Resolve the session using the same path as the app. Never let a request
  // choose whose private block list it reads or changes.
  const session = await handleAuthRequest(new Request(new URL("/.netlify/functions/auth",req.url),{
    method:"POST",headers:{Authorization:token,"Content-Type":"application/json"},body:JSON.stringify({action:"me"})
  }),{storeFactory});
  if (!session.ok) return reply({error:"Sign in again."},401);
  const identity = (await session.json()).user;
  const me = handle(identity?.handle);
  if (!identity?.id || !me || me !== handle(body.username)) return reply({error:"Account mismatch."},403);
  const key = "blocked:" + encodeURIComponent(identity.id);
  const action = String(body.action || "").toLowerCase();
  const blocked = new Set(list(await feedStore.get(key,read)).map(handle).filter(Boolean));
  if (action === "getblockedusers") return reply({ok:true,blockedUsers:[...blocked]});
  if (action === "followers") {
    const offset = Number(body.cursor || 0);
    if (!Number.isSafeInteger(offset) || offset<0) return reply({error:"Invalid cursor."},400);
    const directory = await shelfStore.get("_public_directory",read) || {};
    const names = Object.keys(directory).filter(name=>name!==me && handle(name)===name &&
      directory[name]?.profilePublic===true && !blocked.has(name)).sort();
    const followers=[];
    // The index can be stale. Recheck current visibility before exposing a handle.
    const page = names.slice(offset,offset+24);
    for (let i=0;i<page.length;i+=4) {
      const subset = await Promise.all(page.slice(i,i+4).map(async name=>{
        const shelf = await shelfStore.get(name,read);
        return shelf?.username===name && shelf.profilePublic===true && list(shelf.following).includes(me) ? name : null;
      }));
      followers.push(...subset.filter(Boolean));
    }
    return reply({ok:true,followers,nextCursor:offset+page.length<names.length ? String(offset+page.length):""});
  }
  const target = handle(body.targetUsername);
  if (!target || target===me) return reply({error:"Choose a different collector."},400);
  if (action==="reportcontent") {
    const details = String(body.details || "").trim().slice(0,500);
    if (!details) return reply({error:"Tell us what happened."},400);
    const postId = String(body.postId || "").slice(0,120);
    const id = "rep_" + crypto.randomBytes(10).toString("hex");
    const report = {id,reporter:me,targetUsername:target,postId,details,createdAt:Date.now(),status:"open"};
    // Give each report a private key so concurrent submissions can't overwrite one another.
    await feedStore.setJSON("moderation_reports/"+id,report);
    return reply({ok:true,reportId:id});
  }
  if (action==="blockuser") blocked.add(target);
  else if (action==="unblockuser") blocked.delete(target);
  else return reply({error:"Unknown action."},400);
  await feedStore.setJSON(key,[...blocked]);
  return reply({ok:true,blockedUsers:[...blocked]});
}
