import { handleAuthRequest } from "./auth.mjs";
import { openScopedBlobStore } from "./lib/blob-store.mjs";

// This collection is never returned by shelf or social. The caller may not
// select an owner in the URL or request body.
const reply = (body, status = 200) => Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const validKey = key => typeof key === "string" && key.length <= 650 && /^(?:r:[1-9]\d*|a:.+)$/.test(key);
function want(item) {
  if (!item || typeof item.title !== "string" || !item.title || !validKey(item.key)) return null;
  const data={key:item.key, any:item.any===true, pressingUnconfirmed:item.pressingUnconfirmed===true};
  for(const k of ["title","artist","catno","year","label","format","country","id","masterId","releaseId"])
    data[k]=String(item[k]||"").replace(/[<>]/g,"").slice(0,280);
  if (item.key.startsWith("r:") && "r:"+data.releaseId!==item.key) return null;
  if (/^https?:\/\/[^"'<>\s]+$/i.test(item.cover)) data.cover=item.cover.slice(0,1600);
  if (["mint","nearMint","vgPlus","vg"].includes(item.minimum)) data.minimum=item.minimum;
  if (Number.isFinite(item.max) && item.max>0 && item.max<10000000) data.max=item.max;
  return data;
}
export async function handleWants(req,{store,auth=handleAuthRequest}={}) {
  if (!["GET","POST","DELETE"].includes(req.method)) return reply({error:"Unsupported method"},405);
  const token=req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token || ![2,3].includes(token.split(".").length)) return reply({error:"Sign in to sync wants."},401);
  if (token.split(".").length===2 && !process.env.AUTH_SESSION_SECRET)
    return reply({error:"Private sync requires a configured session secret."},503);
  const result=await auth(new Request(new URL("/.netlify/functions/auth",req.url),{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"me",token})
  }));
  const profile=result.ok && await result.json();
  if (!profile?.ok || !profile.user?.id) return reply({error:"Sign in again to sync wants."},401);
  const id=String(profile.user.id);
  if (req.headers.get("x-account")!==id) return reply({error:"Check your signed-in account."},403);
  const db=await openScopedBlobStore("endgroove-private-wants",{reqUrl:req.url,injectedStore:store});
  if (req.method==="DELETE") { await db.delete(id); return reply({ok:true}); }
  const data=await db.get(id,{type:"json",consistency:"strong"}) || {items:[],updatedAt:0};
  if(req.method==="GET")return reply(data);
  const body=await req.json().catch(()=>null);
  if (!Array.isArray(body?.changes) || body.changes.length>20000) return reply({error:"Check your edits."},400);
  const next=new Map(data.items.map(x=>[x.key,x]));
  for (const change of body.changes){
    if (!validKey(change?.key))return reply({error:"Invalid want."},400);
    if (change.remove===true) { next.delete(change.key); continue; }
    const clean=want(change);
    if (!clean)return reply({error:"Invalid want."},400);
    if (!body.initial || !next.has(change.key)) next.set(change.key,clean);
  }
  const payload={items:[...next.values()],updatedAt:Date.now()};
  if (JSON.stringify(payload).length>4000000)return reply({error:"Wantlist is too large to sync."},413);
  await db.setJSON(id,payload);
  return reply(payload);
}
export default req=>handleWants(req);
