// A public, per-edition reference cache. No shelf IDs, people who saved it,
// notes, pictures or account tokens. The client cannot supply the result.
import {createHash} from "node:crypto";
import {openScopedBlobStore} from "./lib/blob-store.mjs";

export const text=value=>typeof value==="string"?value.normalize("NFC").replace(/\s+/g," ").trim():"";
export function record(input) {
  const artist=text(input?.artist), title=text(input?.title), release=text(input?.release);
  if(!artist||!title||artist.length>180||title.length>180||/[|{}<>\u0000-\u001f]/.test(artist+title)||
    (release&&!/^[1-9]\d{0,10}$/.test(release)))return null;
  return release?{artist,title,release}:{artist,title};
}
export function bookKey(q){
  return "v1/"+createHash("sha256").update(JSON.stringify([q.artist.toLowerCase(),q.title.toLowerCase(),q.release||""])).digest("hex");
}
export const library=(url,store)=>openScopedBlobStore("endgroove-histories",{reqUrl:url,injectedStore:store});
export const day=86400000;
export async function readBook(req,{store}={}){
  const reply=(b,status=200)=>Response.json(b,{status,headers:{"Cache-Control":"no-store"}});
  if(req.method!=="GET")return reply({error:"Use GET."},405);
  const q=record(Object.fromEntries(new URL(req.url).searchParams));
  if(!q)return reply({error:"Check artist and album."},400);
  try{
    const db=await library(req.url,store);
    const entry=await db.get(bookKey(q),{type:"json",consistency:"strong"});
    // The full edition is available under its own key only. No listing API.
    if(entry?.book)return reply({...entry.book,archive:{...entry.book.archive,refreshing:entry.lease>Date.now()}});
    return reply({ok:false,state:entry?.lease>Date.now()?"researching":entry?.until>Date.now()?"sparse":"missing"});
  }catch{return reply({ok:false,state:"unavailable"},503);}
}
export default req=>readBook(req);
