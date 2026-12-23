// Netlify accepts the POST with 202 before running this function, including on
// branch deploys. Failed invocations are retried. Claims protect concurrent saves.
import {library,record,bookKey,day} from "./archive.mjs";
import {researchEdition} from "./session.mjs";

export const config={rateLimit:{windowLimit:20,windowSize:60,aggregateBy:["ip","domain"]}};

const maxAlbums=6;
export async function compile(db,q,{build=researchEdition,now=Date.now}={}){
  const key=bookKey(q), current=await db.getWithMetadata(key,{type:"json",consistency:"strong"});
  const previous=current?.data||{};
  // Recheck older digital and listing-only results once. Serve the previous book
  // during the refresh and respect active workers and provider backoff.
  const recheck=!previous.misses && (
    (previous.book?.data?.digital && !previous.audioChecked) ||
    (previous.book?.archive?.level==="listing" && !previous.creditsChecked));
  if((previous.until>now() && !recheck) || previous.lease>now())return "cached";
  const claim=await db.setJSON(key,{...previous,lease:now()+180000},current?{onlyIfMatch:current.etag}:{onlyIfNew:true});
  if(!claim.modified)return "busy";
  const save=entry=>db.setJSON(key,entry,{onlyIfMatch:claim.etag});
  try{
    const result=await build(q);
    if(!result?.ok){
      // Retry temporary misses without erasing older usable material.
      const misses=(previous.misses||0)+1;
      await save({...previous,misses,lease:0,until:misses>=3?now()+day:0});
      if(misses<3)throw new Error("No response from the public archives");
      return "sparse";
    }
    const {album,bio,data,profile,scene,tracks=[]}=result;
    const grade=album?.highlights?.length?"session":album?.intro?"album":bio?.intro||profile?.intro?"artist":"listing";
    const archive={level:grade,checked:now(),tracks:tracks.length,total:data?.tracks?.length||0,
      references:new Set([album?.url,bio?.url,profile?.url,data?.releaseUrl,scene?.url,
        ...[album,bio,...tracks.map(t=>t.article)].flatMap(w=>[w?.url,...(w?.citations||[]).map(r=>r.url)])].filter(Boolean)).size};
    // A failing provider must not replace a detailed cached story with a track list.
    const old=previous.book;
    const drop=old&&((old.album?.highlights?.length&&!album?.highlights?.length)||
      (old.data?.tracks?.length&&!data?.tracks?.length)||(!album&&old.album));
    const book=drop?old:{...result,archive};
    const written=await save({book,audioChecked:true,creditsChecked:true,until:now()+day*(drop?1:grade==="session"?7:2)});
    return written.modified?"saved":"superseded";
  }catch(error){
    // A conditional write also avoids clearing a newer worker's claim.
    await save({...previous,lease:0}).catch(()=>{});
    throw error;
  }
}
export async function work(req,options={}){
  if(req.method!=="POST"||!req.headers.get("content-type")?.startsWith("application/json"))return;
  const origin=req.headers.get("origin");
  if(origin&&origin!==new URL(req.url).origin)return;
  if(Number(req.headers.get("content-length"))>24000)return;
  const raw=await req.text();
  if(raw.length>24000)return;
  let rows;
  try {rows=JSON.parse(raw).records;}catch{return;}
  if(!Array.isArray(rows)||rows.length>maxAlbums)return;
  const jobs=new Map();
  for(const row of rows){
    const q=record(row);
    if(q)jobs.set(bookKey(q),q);
  }
  if(!jobs.size)return;
  const db=await library(req.url,options.store);
  let failed=0;
  // Complete independent records before asking Netlify to retry the batch.
  for(const q of jobs.values()){
    try{await compile(db,q,options);}catch{failed++;}
  }
  if(failed)throw new Error("Some history requests need another attempt");
}
export default async req=>{await work(req);};
