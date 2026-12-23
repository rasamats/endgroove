import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import {bookKey,record,readBook,day} from "../netlify/functions/archive.mjs";
import {compile,work} from "../netlify/functions/research-background.mjs";
import {articleData,researchEdition} from "../netlify/functions/session.mjs";
import {handleShelfRequest} from "../netlify/functions/shelf.mjs";

const recordA={artist:"The Example",title:"On Tour",release:"21"};
const origin="https://osich--endgroove.netlify.app";
const post=records=>new Request(origin+"/.netlify/functions/research-background",{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify({records})});
const get=(store,q=recordA)=>readBook(new Request(origin+"/.netlify/functions/archive?"+new URLSearchParams(q)),{store}).then(r=>r.json());
function fakeStore(){
  const map=new Map();let serial=0;
  return {
    async getWithMetadata(k){return structuredClone(map.get(k))||null;},
    async get(k){return structuredClone(map.get(k)?.data)||null;},
    async setJSON(k,v,o={}){
      if(o.onlyIfNew&&map.has(k)||o.onlyIfMatch&&map.get(k)?.etag!==o.onlyIfMatch)return {modified:false};
      const etag="revision-"+(++serial);
      map.set(k,{etag,data:structuredClone(v)});
      return {etag,modified:true};
    }
  };
}
const ready={ok:true,album:{url:"https://example.org",highlights:[{topic:"Studio",text:"The story"}]},data:{tracks:[{title:"A"},{title:"B"}]},tracks:[{title:"A",passage:"A story"}]};
test("a server receipt survives client exit, duplicate saves and overlapping research",async()=>{
  let finish;
  const hold=new Promise(resolve=>finish=resolve);
  const store=fakeStore(),received=[];
  const build=async q=>{received.push(q);await hold;return ready;};
  const first=work(post([{...recordA,price:55,username:"friend",notes:"private"},recordA]),{store,build});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await get(store)).state,"researching");
  await work(post([recordA]),{store,build});
  finish();await first;
  await work(post([recordA]),{store,build});
  assert.deepEqual(received,[recordA]);
  const result=await get(store);
  assert.equal(result.archive.level,"session");
  assert.equal(result.archive.total,2);
  assert.equal(result.archive.tracks,1);
  assert.equal(result.archive.references,1);
  assert.equal((await get(store,{...recordA,release:"22"})).state,"missing");
  assert.doesNotMatch(JSON.stringify(result),/friend|private|price/);
});
test("batch retries preserve completed work and expired claims can be recovered",async()=>{
  const store=fakeStore(),counts=new Map();
  const build=async q=>{
    const n=counts.get(q.release)||0;counts.set(q.release,n+1);
    if(q.release==="21"&&!n)throw Error("retry");
    return ready;
  };
  const b={...recordA,release:"22"};
  await assert.rejects(work(post([recordA,b]),{store,build}),/attempt/);
  assert.equal((await get(store,b)).ok,true);
  await work(post([recordA,b]),{store,build});
  assert.deepEqual([...counts.values()],[2,1]);
  const q={...recordA,release:"23"};
  await store.setJSON(bookKey(q),{lease:Date.now()-50000});
  assert.equal(await compile(store,q,{build}),"saved");
});
test("temporary misses back off, thin refresh cannot erase a richer session",async()=>{
  const db=fakeStore(), build=async()=>({ok:false});
  for(let n=0;n<2;n++)await assert.rejects(compile(db,recordA,{build}));
  assert.equal(await compile(db,recordA,{build}),"sparse");
  assert.equal((await get(db)).state,"sparse");
  const inDays=n=>()=>Date.now()+day*n;
  await compile(db,recordA,{build:async()=>ready,now:inDays(2)});
  await compile(db,recordA,{build:async()=>({ok:true,bio:{intro:"artist"}}),now:inDays(12)});
  assert.equal((await get(db)).archive.level,"session");
});
test("over-limit jobs, invalid identifiers and unsupported inputs never launch a lookup",async()=>{
  const store=fakeStore();let hits=0;
  const build=async()=>{hits++;return ready;};
  await work(post(Array(7).fill(recordA)),{store,build});
  await work(post([null,{title:"missing"}, {...recordA,release:"unknown"}]),{store,build});
  assert.equal(record({...recordA,title:"a|b"}),null);
  assert.equal(hits,0);
  assert.notEqual(bookKey(recordA),bookKey({...recordA,artist:"Example"}));
  assert.equal(bookKey(recordA),bookKey({...recordA,artist:"THE EXAMPLE"}));
});
test("all tracks get checked, album mentions supplement tracks without standalone articles and unrelated pages stay out",async t=>{
  const calls=[];
  const album={pageid:61,title:"On Tour (album)",extract:'On Tour is the second album released by The Example in 1974.\n== Recording ==\nThe musicians recorded “Instrumental” live in the studio in 1973 before the rest of the album was finished.\n== Critical reception ==\nAn influential critic said that the band found a new direction on the road during that year.'};
  const single={pageid:62,title:"A Single (song)",extract:"A Single is a song by The Example. They recorded the song for the second album."};
  const bio={pageid:63,title:"The Example",extract:"The Example is a rock band that performed across the continent and recorded its first album in 1971."};
  t.mock.method(globalThis,"fetch",async url=>{
    const q=new URL(url).searchParams, titles=q.get("titles")||"";
    if(url.includes("/releases/21"))return Response.json({id:21,title:"On Tour",artists:[{name:"The Example",id:3}],
      tracklist:[{position:"A1",title:"A Single"},{position:"A2",title:"Instrumental"},{position:"B1",title:"Other Song"}]});
    calls.push(titles);
    const pages=q.has("pageids")?{61:album,62:single,63:bio}:titles.startsWith("On Tour")?{61:album}:titles.startsWith("The Example")?{63:bio}:
      {62:single,90:{pageid:90,title:"Other Song (song)",extract:"Other Song is a song by Another Group."}};
    return Response.json({query:{pages}});
  });
  const data=await researchEdition(recordA);
  assert.deepEqual(data.tracks.map(t=>t.title),["A Single","Instrumental"]);
  assert.ok(calls.some(s=>s.includes("Other Song (song)")));
  assert.match(data.tracks[1].passage,/live in the studio/);
  assert.equal(data.tracks[0].article.expanded,true);
  assert.equal(data.album.reception[0].topic,"Critical reception");
});
test("same-year sessions keep distinct evidence and literal track mentions",()=>{
  const a=articleData({pageid:15,extract:'An album.\n== Recording ==\nThe players recorded "River" in 1982 at a festival. The strings were recorded in a different studio later in 1982.'},"album",[{title:"River"},{title:"The"}]);
  assert.equal(a.timeline.length,2);
  assert.equal(a.mentions.length,1);
});
test("private shelves require a matching verified owner for reads and writes, including public query writes",async()=>{
  const store=fakeStore(),url=origin+"/.netlify/functions/shelf?user=alice";
  const request=(suffix="",write=false)=>new Request(url+suffix,write?{method:"POST",body:JSON.stringify({crateIds:["id"],profilePublic:true})}:{});
  const me={store,verify:async()=>({handle:"alice",id:"123"})};
  for(const req of [request(),request("",true),request("&public=1",true)])assert.equal((await handleShelfRequest(req,{store})).status,401);
  assert.equal((await handleShelfRequest(request("",true),me)).status,200);
  for(const user of [{handle:"alice",id:"wrong"},{handle:"bob",id:"123"}]){
    for(const req of [request(),request("",true)])assert.equal((await handleShelfRequest(req,{store,verify:async()=>user})).status,403);
  }
  const publicData=await handleShelfRequest(request("&public=1"),{store});
  assert.equal(publicData.status,200);assert.equal((await publicData.json()).ownerId,undefined);
  assert.equal((await handleShelfRequest(request(),me)).status,200);
});
function client(){
  const requests=[],store=new Map(),timers=[];
  const ctx={window:{addEventListener(){}},document:{addEventListener(){}},navigator:{onLine:true},
    state:{username:"collector",crateIds:["lp"]},ALBUMS:{lp:{...recordA,paid:100}},shelfIdentity:a=>({release:a.release}),
    localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},canCallCloudApi:()=>true,clearTimeout(){},
    setTimeout:(fn,delay)=>timers.push({fn,delay}),AbortSignal,URLSearchParams,
    fetch:async (url,opts)=>{requests.push([url,opts]);return {ok:true,status:202};}};
  vm.runInNewContext(fs.readFileSync("side-a/research.js","utf8"),ctx);
  return {api:ctx.window.egResearch,ctx,requests,timers};
}
test("song and shelf saves immediately launch a single keepalive job without identity, notes or audio",async()=>{
  const {api,ctx,requests}=client();
  api.enqueue(ctx.ALBUMS.lp,"Secret");
  api.enqueue(ctx.ALBUMS.lp);
  assert.equal(requests.length,1);
  const [url,init]=requests[0];assert.match(url,/research-background$/);
  assert.equal(init.credentials,"omit");assert.equal(init.keepalive,true);
  assert.deepEqual(JSON.parse(init.body),{records:[recordA]});
});
test("offline and disabled research wait, scanning restarts from the saved shelf",async()=>{
  const {api,ctx,timers,requests}=client();
  ctx.navigator.onLine=false;api.enqueue(ctx.ALBUMS.lp);assert.equal(requests.length,0);
  api.setting(false);ctx.navigator.onLine=true;api.scan();assert.equal(timers.length,0);
  api.setting(true);timers.shift().fn();await timers.shift().fn();
  assert.equal(requests.length,1);
});
test("a bonus video in Apple's song feed is excluded even when refreshing a cached digital listing",async t=>{
  const q={artist:"The Example",title:"On Tour"};
  const store=fakeStore();
  const before={ok:true,data:{digital:true,tracks:[{title:"Intro"},{title:"On Tour"}]}};
  await store.setJSON(bookKey(q),{book:before,until:Date.now()+day});
  const collection={collectionId:81,artistName:q.artist,collectionName:q.title};
  const item={...collection,wrapperType:"track"};
  let requests=0;
  t.mock.method(globalThis,"fetch",async url=>{
    requests++;
    if(url.includes("itunes.apple.com/search"))return Response.json({results:[collection]});
    if(url.includes("itunes.apple.com/lookup"))return Response.json({results:[
      {...item,kind:"song",trackName:"Intro"},
      {...item,kind:"music-video",trackName:"On Tour"},
      {...item,kind:"song",trackName:"Other",collectionId:82}
    ]});
    return Response.json({query:{pages:{}}});
  });
  assert.equal(await compile(store,q),"saved");
  const book=await get(store,q);
  assert.deepEqual(book.data.tracks.map(row=>row.title),["Intro"]);
  assert.equal(book.archive.total,1);
  const first=requests;
  assert.equal(await compile(store,q),"cached");
  assert.equal(requests,first);
});
test("an ensemble can use its credited pianist's history without confusing a same-name LP for an artist",async t=>{
  const q={artist:"The Robin Archer Trio*",title:"Dawn",release:"23"};
  const store=fakeStore();
  await store.setJSON(bookKey(q),{book:{ok:true,data:{tracks:[{title:"One"}]},archive:{level:"listing"}},until:Date.now()+day});
  let role="Piano";
  const group={pageid:61,title:"The Robin Archer Trio",extract:"The Robin Archer Trio is an album by American jazz pianist Robin Archer, issued in 1960."};
  const artist={pageid:62,title:"Robin Archer",extract:"Robin Archer is a jazz pianist who toured with several bands before forming a trio."};
  const album={pageid:63,title:"Dawn (Robin Archer album)",extract:"Dawn is an album by American jazz pianist Robin Archer featuring the original trio."};
  t.mock.method(globalThis,"fetch",async url=>{
    if(url.includes("/releases/23"))return Response.json({id:23,title:q.title,artists:[{name:"The Robin Archer Trio",id:9}],
      tracklist:[{position:"A1",title:"One"}],extraartists:[{name:"Robin Archer",role}]});
    if(url.includes("/artists/9"))return Response.json({});
    const args=new URL(url).searchParams,titles=(args.get("titles")||"").split("|");
    const pages=[group,artist,album].filter(p=>titles.includes(p.title)||String(p.pageid)===args.get("pageids"));
    return Response.json({query:{pages:Object.fromEntries(pages.map(p=>[p.pageid,p]))}});
  });
  assert.equal(await compile(store,q),"saved");
  const result=await get(store,q);
  assert.equal(result.bio.title,"Robin Archer");
  assert.equal(result.album.title,"Dawn (Robin Archer album)");
  assert.equal(result.data.tracks[0].side,"A1");
  assert.equal(await compile(store,q),"cached");
  role="Photography";
  const unrelated=await researchEdition(q);
  assert.equal(unrelated.bio,null);
  assert.equal(unrelated.album,null);
});
test("album article fallback omits bonus programs and never guesses vinyl sides",async()=>{
  const {articleListing}=await import("../netlify/functions/session.mjs");
  const program=articleListing('== Track listing ==\n{{Track listing\n| title1 = [[Song 1 (song)|Song 1]]\n| title2 = Song 2\n}}\n=== Reissue bonus tracks ===\n|title3=Third\n== Credits ==');
  assert.deepEqual(program,[{title:"Song 1",side:""},{title:"Song 2",side:""}]);
});
test("research chooses an actual studio decision over a generic recording date",()=>{
  const data=articleData({pageid:1,extract:"A debut.\n== Recording ==\nThe band recorded a full album in their hometown with their familiar engineer.\nThe drummer suggested dropping the last chorus and the singer agreed to try it."},"album");
  assert.match(data.story,/drummer/);
});
