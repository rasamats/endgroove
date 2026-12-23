import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import handler from "../netlify/functions/discogs.mjs";

// Run the browser extension with an isolated fake collection and no network.
const script=fs.readFileSync(new URL("../side-a/copies.js",import.meta.url),"utf8");
function client(){
  const storage=new Map(), calls=[];
  const success=id=>({ok:true,instanceId:id});
  const album={id:"one",artist:"Band",title:"Test",discogs:{releaseId:"15",masterId:"10"}};
  const state={username:"collector",discogsUsername:"Alice",discogsInstanceMap:{},discogsCollectionIds:[],
    crateIds:["one"],selectedCrateIds:[],albumCrateMap:{},albumRatings:{},importedAlbums:{},crates:[]};
  const ctx={state,ALBUMS:{one:album},window:{},document:{addEventListener(){}},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    shelfStorageKey:k=>k,shopping:()=>({key:"wants"}),discogsReleaseNumber:v=>String(v||""),
    isDiscogsConnected:()=>true,getDiscogsAuthPayload:()=>({token:"test-only"}),
    shelfIdentity:v=>({master:v.discogs.masterId,release:v.discogs.releaseId,name:v.artist+"|"+v.title}),
    callDiscogsApi:async p=>{calls.push(p);return success(1+calls.length);},
    render(){},persistCrate(){},showToast(){},saveDiscogsAuthLocal(){},confirm:()=>true,
    escapeHtml:v=>String(v),renderShelfAlbumCard:a=>a.id};
  vm.runInNewContext(script.replace("window.egCopies =", "window.test={book,copies,sync,importLinks,archive,summarize,photos,restore,mockVault:fn=>{vault=fn},mockPreview:fn=>{preview=fn}};window.egCopies ="),ctx);
  return {api:ctx.window.egCopies, t:ctx.window.test,ctx,calls,state,album,storage};
}
const tick=()=>new Promise(r=>setImmediate(r));
test("Imports preserve two instances, links and private details across reload and correction",()=>{
  const {api,t,album,state}=client();
  for(let i=0;i<2;i++){
    const imp=t.importLinks("Alice");
    for (const instance_id of [91,92])imp.link("one",{instance_id,id:15});
    imp.finish();
    assert.equal(t.copies("one").length,2);
    t.copies("one")[0].loan="Lender";
  }
  assert.equal(t.copies("one")[1].instance,"92");
  assert.equal(t.copies("one")[0].instance,"91");
  assert.doesNotMatch(JSON.stringify(album),/Lender/);
  const backup=JSON.stringify(t.archive());
  assert.match(backup,/Lender/);
  assert.doesNotMatch(backup,/test-only/);
  state.username="someone-else";
  assert.equal(t.copies("one")[0].loan,undefined);
  state.username="collector";
  api.corrected("one");
  assert.equal(t.copies("one")[0].loan,"Lender");
  assert.equal(t.copies("one")[0].instance,undefined);
});
test("Multiple edition grid collapses matching masters only",()=>{
  const {api,album}=client();
  const copy={...album,id:"two",discogs:{releaseId:"16",masterId:"10"}};
  assert.match(api.list([album,copy]),/2 copies/);
  copy.discogs.masterId="99";
  assert.equal(api.list([album,copy]),"onetwo");
});
test("Confirmed adds sync once while tentative scans and declined policy stay local",async()=>{
  const {api,t,ctx,calls,album}=client();
  album.pressingUnconfirmed=true;
  api.added("one");
  assert.equal(calls.length,0);
  album.pressingUnconfirmed=false;
  api.added("one");api.added("one");
  await tick();
  assert.equal(calls.length,1);
  assert.equal(calls[0].action,"copy-add");
  assert.equal(t.copies("one")[0].instance,"2");
  api.bought(album,"25","vgPlus");
  await tick();
  assert.deepEqual(Array.from(calls[1].known),["2"]);
  assert.equal(t.copies("one")[1].instance,"3");
  assert.equal(t.copies("one")[1].paid,"25");
  assert.equal(t.copies("one")[1].vinyl,"VG+");
  assert.doesNotMatch(JSON.stringify(calls),/paid|VG\+/);
  ctx.confirm=()=>false;
  assert.equal(api.bought(album,"50"),false);
  assert.equal(calls.length,2);
  const second=client();
  second.ctx.confirm=()=>false;
  second.api.added("one");
  assert.equal(second.calls.length,0);
});
test("Interrupted writes get read-only reconciliation before any retry",async()=>{
  const {api,t,ctx,calls}=client();
  ctx.callDiscogsApi=async p=>{calls.push(p);throw Error("Timeout");};
  api.added("one");
  await tick();
  const card=t.copies("one")[0];
  assert.equal(card.status,"Needs review");
  ctx.callDiscogsApi=async p=>{calls.push(p);return {ok:true,instanceId:"65"};};
  await t.sync("one",card);
  assert.equal(calls.length,2);
  assert.equal(calls[1].checkOnly,true);
  assert.equal(card.instance,"65");
});
test("Changing accounts mid-request cannot attach an instance to someone else's shelf",async()=>{
  const {api,t,state}=client();
  api.added("one");
  state.username="next";
  await tick();
  assert.equal(t.copies("one")[0].instance,undefined);
  assert.equal(state.discogsCollectionIds.length,0);
});
test("Preview counts repeat pressings and flags missing entries",()=>{
  const {t}=client();
  const r={basic_information:{id:1,title:"LP"},folder_id:2};
  const summary=t.summarize([{releases:[r,r,{id:2}]}]);
  assert.equal(summary.copies,2);assert.equal(summary.missing,1);
  assert.equal(summary.distinct,1);assert.equal(summary.extra,1);
  assert.equal(summary.folders.length,1);
});
test("Discogs proxy reconciles new copies, skips ambiguous or interrupted reads, and checks retries",async()=>{
  const orig=globalThis.fetch;
  try{
    let reads=0,writes=0,status=200,ids=[1001];
    globalThis.fetch=async (url,options)=>{
      if(options.method==="POST") {writes++;return Response.json({instance_id:1002});}
      reads++;
      return Response.json({releases:ids.map(instance_id=>({instance_id}))},{status});
    };
    const run=async(known,checkOnly=false)=>handler(new Request("https://test.invalid/",{method:"POST",
      body:JSON.stringify({action:"copy-add",username:"sample",token:"mock",known,checkOnly,releaseId:12})}));
    assert.equal((await (await run([])).json()).instanceId,1001);
    assert.equal(writes,0);
    assert.equal((await (await run(["1001"],true)).json()).missing,true);
    assert.equal(writes,0);
    assert.equal((await (await run(["1001"])).json()).instanceId,1002);
    assert.equal(writes,1);
    ids.push(1002);
    assert.equal((await (await run(["1001"],true)).json()).instanceId,1002);
    assert.equal((await run([])).status,409);
    status=429; assert.equal((await run([])).status,429);
    assert.equal(reads,6);assert.equal(writes,1);
  } finally {globalThis.fetch=orig;}
});

test("A tentative scan cannot block syncing a confirmed copy with the same release ID",async()=>{
  const {ctx,album,state,api,calls}=client();
  ctx.ALBUMS.guess={...album,id:"guess",pressingUnconfirmed:true};
  state.crateIds.unshift("guess");
  api.added("one");
  await tick();
  assert.equal(calls.length,1);
  assert.equal(calls[0].releaseId,"15");
});

test("Split records sync in order instead of waiting for each other indefinitely",async()=>{
  const {ctx,album,state,t,calls}=client();
  ctx.ALBUMS.split={...album,id:"split"};
  state.crateIds.push("split");
  const one={},two={};
  Object.assign(t.book().cards,{one:[one],split:[two]});
  await t.sync("split",two);
  assert.equal(calls.length,0);
  await t.sync("one",one);
  await t.sync("split",two);
  assert.equal(calls.length,2);
  assert.deepEqual([...calls[1].known],["2"]);
  assert.equal(two.instance,"3");
});
test("One unknown master groups only with an unambiguous album",()=>{
  const {api,album}=client();
  const unlinked={...album,id:"unlinked",discogs:{}};
  assert.match(api.list([album,unlinked]),/2 copies/);
  assert.doesNotMatch(api.list([album,unlinked,{...album,id:"another",discogs:{masterId:"21"}}]),/copies/);
});
test("Private photos load older single-image cards and only accept JPEG previews",()=>{
  const {t}=client();
  const photo="data:image/jpeg;base64,abc=";
  assert.deepEqual([...t.photos({photo})],[photo]);
  assert.deepEqual([...t.photos({photos:[photo,"invalid",photo]})],[photo,photo]);
  assert.equal(t.photos({photos:Array(6).fill(photo)}).length,4);
});
test("Discogs import stages every page and keeps later releases after a skipped-only page",async()=>{
  const {t,ctx,api}=client();
  const stored=new Map();
  t.mockVault(async (k,v)=>v===undefined?stored.get(k):stored.set(k,v));
  ctx.setTimeout=fn=>fn();
  ctx.callDiscogsApi=async({action,page})=>action==="wantlist"?{pagination:{items:0}}:{
    pagination:{items:2,pages:2},
    releases:page===1?[{id:12}]:[{id:22,instance_id:5,basic_information:{id:22,title:"Next LP"}}]
  };
  t.mockPreview(async()=>({wants:false}));
  const plan=await api.prepare("Alice");
  assert.equal(plan.pages.length,1);
  assert.equal(plan.pages[0].releases[0].id,22);
  assert.ok([...stored.keys()].some(k=>k.endsWith("/before")));
});
test("Restoring a local snapshot pauses wants sync before rendering, and avoids Discogs writes",async()=>{
  const {t,ctx,state,storage,calls}=client();
  const backup=t.archive();
  backup.data.shopping={wants:[{key:"r:2",title:"Recovered"}]};
  t.mockVault(async()=>backup);
  ctx.normalizeAlbum=a=>a;
  ctx.shoppingData={};
  let paused=false;
  ctx.window.egStore={pauseForRecovery(){paused=true;}};
  state.crateIds=[];
  await t.restore();
  assert.equal(paused,true);
  assert.equal(calls.length,0);
  assert.deepEqual([...state.crateIds],["one"]);
  assert.equal(JSON.parse(storage.get("wants")).wants[0].title,"Recovered");
});
