import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {handleWants} from "../netlify/functions/wants.mjs";
const js=fs.readFileSync(new URL("../side-a/store.js",import.meta.url),"utf8");
const item={key:"r:123",title:"Album",artist:"Test",releaseId:"123",max:28,minimum:"vgPlus",any:true};
function backend(){
  const storage=new Map();
  const store={
    get: async k=>storage.get(k),
    setJSON: async(k,v)=>storage.set(k,v),
    delete:async k=>storage.delete(k)
  };
  const auth=async req=>{
    const body=await req.json();
    assert.equal(body.action,"me");
    const id=body.token.split(".")[0];
    return id==="bad"? Response.json({}, {status:401}):Response.json({ok:true,user:{id}});
  };
  return { storage, request:(user,body,account=user)=>handleWants(new Request("https://example.test/wants?user=someone",{
    method:body?"POST":"GET", headers:{"X-Account":account,Authorization:user?"Bearer "+user+".fake.test":""},
    body:body?JSON.stringify(body):undefined
  }),{store,auth})};
}

test("Only authenticated wants are readable, scoped by verified identity with no public option",async()=>{
  const {request,storage}=backend();
  assert.equal((await request("")).status,401);
  assert.equal((await request("bad")).status,401);
  assert.equal((await request("one",null,"two")).status,403);
  const res=await request("one",{changes:[{...item,notes:"private",recent:[{}],token:"secret"}]});
  assert.equal(res.status,200);
  assert.equal(res.headers.get("Cache-Control"),"private, no-store");
  assert.equal(storage.get("one").items[0].max,28);
  assert.doesNotMatch(JSON.stringify(storage.get("one")),/recent|token|private/);
  assert.equal((await (await request("two")).json()).items.length,0);
  assert.equal((await request("two",{changes:[{...item,key:"r:42"}]})).status,400);
});
test("First merge keeps online limits. Later edits and removals preserve other wants",async()=>{
  const {request}=backend();
  await request("one",{changes:[item]});
  await request("one",{initial:true,changes:[{...item,max:10},{...item,key:"a:album"}]});
  const data=await (await request("one")).json();
  assert.equal(data.items.length,2);
  assert.equal(data.items[0].max,28);
  const update=await (await request("one",{changes:[{...item,max:15}]})).json();
  assert.equal(update.items[0].max,15);
  const removed=await (await request("one",{changes:[{key:item.key,remove:true}]})).json();
  assert.deepEqual(removed.items.map(i=>i.key),["a:album"]);
});
function client(){
  const requests=[],s={key:"settings",wants:new Map([[item.key,item]]),recent:[],price:"25",grade:"vgPlus"};
  const ctx={
    window:{addEventListener(){},egCopies:{bought:(a,p,g)=>{requests.push({a,p,g});return true;}}},
    state:{authUser:{id:"id"},authToken:"mock",crateIds:["1"],albumPricesCache:{}},ALBUMS:{1:{title:"Other LP"}},
    document:{getElementById(){}},navigator:{onLine:true},localStorage:{getItem:()=>null,setItem(){}},
    shopping:()=>s, positivePrice:v=>v?Number(v):null, usd:v=>"$"+v,escapeHtml:s=>String(s),
    wantedStatus:()=>({item}),scanGuess:()=>false,confirm:()=>true,saveShopping:(s,r,w)=>{s.wants=w;return true;},
    render(){},showToast(){},clearTimeout(){},setTimeout(){},
    fetch:async(url,{body})=>{requests.push(JSON.parse(body));return Response.json({items:[item]});}
  };
  vm.runInNewContext(js.replace("window.egStore={","window.tests={verdict,localSearch,syncContext,sync,buy};window.egStore={"),ctx);
  return {t:ctx.window.tests,api:ctx.window.egStore,s,requests,ctx};
}
test("Store decisions respect minimum grade, limits and missing prices",()=>{
  const {t,api}=client();
  assert.match(t.verdict(item,25,28,"nearMint"),/Matches/);
  assert.match(t.verdict(item,25,28,"vg"),/Below/);
  assert.match(t.verdict(item,30,28,"mint"),/Above/);
  assert.match(t.verdict(item,null,28,"mint"),/Enter price/);
  assert.match(t.verdict(item,20,28,""),/Check vinyl grade/);
  assert.match(api.decision(item,item,25,28,{salesHistory:{sales:[{date:"2026-01-01",price:24,condition:"VG+"}]}}),/Last Discogs sale/);
  assert.match(api.rules(item),/Any pressing/);
});
test("Store Bought disallows double taps and only clears one want",()=>{
  const {t,requests,s}=client();
  s.wants.set("r:456",{...item,key:"r:456",releaseId:"456"});
  const a={id:"copy"};
  t.buy(a); t.buy(a);
  assert.equal(requests.length,1);
  assert.equal(requests[0].g,"vgPlus");
  assert.deepEqual([...s.wants.keys()],["r:456"]);
});
test("Offline index returns local wants and owned LPs without a network request",async()=>{
  const {t,api,requests,ctx}=client();
  ctx.navigator.onLine=false;
  assert.match(t.localSearch("album"),/Wanted/);
  assert.match(t.localSearch("other"),/Owned/);
  assert.match(api.decision(item,item,25,28,{lowestPrice:"$20"}),/Offline/);
  assert.doesNotMatch(api.decision(item,item,25,28,{lowestPrice:"$20"}),/Lowest/);
  const sync=t.syncContext();sync.enabled=true;sync.dirty.add("r:123");
  await t.sync(sync);
  assert.equal(requests.length,0);
  assert.equal(sync.dirty.size,1);
  ctx.navigator.onLine=true;
  await t.sync(sync);
  assert.equal(sync.dirty.size,0);
  assert.equal(requests[0].changes.length,1);
});

test("A stale request cannot overwrite wants after local recovery",async()=>{
  const {ctx,api,t,s}=client();
  const c=t.syncContext();
  c.enabled=true;
  c.dirty.add(item.key);
  let finish;
  ctx.fetch=()=>new Promise(resolve=>{finish=resolve});
  const outstanding=t.sync(c);
  api.pauseForRecovery();
  s.wants.clear();
  finish(Response.json({items:[item]}));
  await outstanding;
  assert.equal(s.wants.size,0);
  assert.equal(t.syncContext().enabled,false);
});
test("Store compares completed sales first and labels estimates separately, expiring stale prices",()=>{
  const src=fs.readFileSync(new URL("../index.html",import.meta.url),"utf8");
  const start=src.indexOf("function storeComparison(a)");
  const end=src.indexOf("// Public ownership",start);
  const {ctx,api,s}=client();
  ctx.window.egStore=api;
  ctx.shelfIdentity=()=>({release:"123"});
  ctx.discogsReleaseNumber=v=>String(v);
  ctx.state.albumPricesCache["1"]={checkedAt:Date.now(),discogs:{
    releaseId:"123",currency:"GBP",lowestPrice:"£12",
    salesHistory:{median:30},conditionPrices:{vgPlus:{currency:"USD",value:20}}
  }};
  const compare=vm.runInNewContext(src.slice(start,end)+";storeComparison",ctx);
  const a={id:"1"};
  s.grade="vgPlus";s.price="25";
  const html=compare(a);
  assert.match(html,/Sold median/);
  assert.match(html,/17% below median/);
  assert.match(html,/25% above estimate/);
  assert.match(html,/GBP £12/);
  ctx.state.albumPricesCache["1"].checkedAt-=301000;
  assert.doesNotMatch(compare(a),/above estimate|below median|£12/);
  assert.match(compare(a),/Refresh sales/);
  ctx.navigator.onLine=false;
  assert.doesNotMatch(compare(a),/Refresh sales|Sold median/);
});
