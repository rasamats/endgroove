import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import editions, { releaseInfo, versionInfo } from "../netlify/functions/editions.mjs";
const source = fs.readFileSync(new URL("../index.html",import.meta.url),"utf8");
const guide = fs.readFileSync(new URL("../side-a/editions.js",import.meta.url),"utf8");
function launch() {
  let click;
  const html = {}, state = {username:"jp",crateIds:["discogs-1"],pressingVerified:{},discogsCollectionIds:["discogs-1"],
    importedAlbums:{},discogsInstanceMap:{"discogs-1":123},albumPricesCache:{},selectedAlbumId:"discogs-1"};
  const ctx = vm.createContext({ state, ALBUMS:{}, VINYL_FALLBACK_SVG:"", window:{confirm:()=>true}, crypto:{randomUUID:()=>"new"}, URLSearchParams,
    document:{addEventListener:(event,cb)=>{click=cb;},body:{append(){}},createElement:()=>html.dialog=({
      setAttribute(){},addEventListener(){},showModal(){this.open=true;},close(){this.open=false;},querySelectorAll:()=>[],
      querySelector:q=>html[q] ||= {},set innerHTML(val){html.output=val;}
    })},
    localStorage:{getItem:k=>html[k],setItem:(k,v)=>html[k]=v},
    openAlbumStory(){},persistCrate(){},showToast(){},fetch:async url=>{
      const id = new URL(url,"https://example.com").searchParams.get("release");
      const data = id ? releaseInfo({...example,id,year:1970+Number(id),master_id:4}) :
        {versions:[{release:"2",cat:"A2"}],page:1,pages:1};
      return {ok:true,json:async()=>data};
    }
  });
  for (const fn of ["normalizeAlbum","escapeHtml","shelfIdentity","discogsReleaseNumber","parseDiscogsIdFromUrl",
    "normalizeArtistTitleKey","availableEditionId","shopItem","shopKey","scanGuess","albumFromSearchHit","discogsSearchUrl"]) {
    const match = source.match(new RegExp("^    function "+fn+"\\([\\s\\S]*?^    }","m"));
    assert.ok(match, fn);
    vm.runInContext(match[0],ctx);
  }
  vm.runInContext(guide,ctx);
  const current = ctx.ALBUMS["discogs-1"] = ctx.normalizeAlbum({id:"discogs-1",title:"In Orbit", artist:"The Stars", label:"Galaxy",
    catalogNo:"GL 31",discogs:{releaseId:"1",masterId:"4"},pressing:{plants:"Galaxy",runoutSample:"GL-31"}});
  return {api:ctx.window.egEditions,current,ctx,state,html,click:action=>click({target:{closest:()=>({dataset:{egEd:action}})}})};
}
const example={id:1, title:"In Orbit",artists_sort:"The Stars",year:1971,notes:"<script>evil()</script>",labels:[{name:"Galaxy",catno:"GL 31"}],
  formats:[{name:"Vinyl"}], companies:[{name:"Wrong",entity_type_name:"Mastered At"},{name:"Right",entity_type_name:"Pressed By"}],
  identifiers:[{type:"Barcode",value:"1234"},{type:"Matrix / Runout",description:"Label side A",value:"CS-X"},
    {type:"Matrix / Runout",description:"Side A etched",value:"GL-31-A1"},{type:"Matrix / Runout",description:"Side B variant 2",value:"GL-31-B-3"}],
  images:[{uri:"javascript:bad()"},{uri:"https://fake-discogs.com/img"},{uri:"https://i.discogs.com/photo"}]};
test("guide preserves side-specific variants and sources and filters misleading data",()=>{
  const d=releaseInfo({...example,released:"1974-00-00"});
  assert.equal(d.date,"1974");
  assert.equal(d.identifiers.at(-1).desc,"Side B variant 2");
  assert.equal(d.photos.length,1);
  assert.equal(versionInfo({versions:[{id:1,major_formats:["CD"]},{id:2,major_formats:["Vinyl"]}]},1).versions[0].release,"2");
  const {api,current}=launch();
  assert.equal(current.pressing.runoutSample,"Unknown");
  assert.equal(current.pressing.plants,"Unknown");
  assert.equal(api.matches(current,"GL31"),false);
  assert.match(api.nextCheck(d),/GL-31-A1/);
  assert.match(api.nextCheck(d,{...d,cat:"CL 45"}),/CL 45/);
  assert.match(api.nextCheck(d,{...d,cat:"",identifiers:[]}),/closer look/);
  current.pressing.matrixValues=["X-L1 A", "X-L2 B-11"];
  assert.equal(api.lookup("l2 b11")[0].id,current.id);
  assert.equal(api.matches(current,"x---l2"),true);
  assert.equal(api.matches(current,"--"),false);
});
test("guide loads version details, saves privately and corrects without changing the local ID or sending Discogs writes",async()=>{
  const {api,current,ctx,state,html,click}=launch();
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  click("save");
  assert.match(api.queue(),/In Orbit/);
  state.username="someone";assert.equal(api.queue(),"");state.username="jp";
  api.show(current);
  await tick();
  assert.match(html.output,/Right/);
  assert.match(html.output,/Side B variant 2/);
  assert.doesNotMatch(html.output,/<script>/);
  const select = html["[data-choices]"];
  assert.match(select.innerHTML,/A2/);
  let corrected;
  ctx.window.egCopies = {canCorrect:()=>true, corrected:id=>{corrected=id;}};
  html.dialog.onchange({target:{value:"2",hasAttribute:n=>n==="data-choices"}});
  await tick();
  assert.match(html.output,/1972/);
  ctx.window.confirm=()=>false;
  click("use-2");
  assert.equal(state.discogsInstanceMap[current.id],123);
  ctx.window.confirm=()=>true;
  click("use-1");
  assert.equal(state.importedAlbums[current.id].editionChecked,"1");
  assert.equal(state.discogsInstanceMap[current.id],123);
  assert.equal(corrected,undefined);
  api.show(ctx.ALBUMS[current.id]);
  await tick();
  html.dialog.onchange({target:{value:"2",hasAttribute:n=>n==="data-choices"}});
  await tick();
  click("use-2");
  assert.equal(ctx.ALBUMS[current.id].discogs.releaseId,"2");
  assert.equal(ctx.ALBUMS[current.id].pressing.plants,"Right");
  assert.equal(ctx.ALBUMS[current.id].pressing.runoutSample,"GL-31-A1");
  assert.equal(state.discogsInstanceMap[current.id],undefined);
  assert.equal(corrected,current.id);
  assert.equal(ctx.availableEditionId(current.id,"1"),"discogs-1-edition-1");
});
test("public evidence proxy rejects non-numeric IDs, ambiguous queries and unsafe pagination",async()=>{
  for (const query of ["release=1&master=2","release=0","master=foo","master=2&page=-1","release=..%2Fusers"]) {
    const result = await editions(new Request("https://example.com/?"+query));
    assert.equal(result.status,400);
  }
});

test("comparing a candidate from an in-store scan never replaces the edition at home",async()=>{
  const {api,current,ctx,state,html,click}=launch();
  state.lastIdentifiedAlbumId=current.id;
  state.lastScanMatch={catalogNo:"G12"};
  api.show(current);
  await new Promise(resolve=>setImmediate(resolve));
  html.dialog.onchange({target:{value:"2",hasAttribute:n=>n==="data-choices"}});
  await new Promise(resolve=>setImmediate(resolve));
  click("use-2");
  assert.equal(ctx.ALBUMS[current.id].discogs.releaseId,"1");
  assert.equal(ctx.ALBUMS[state.lastIdentifiedAlbumId].discogs.releaseId,"2");
  assert.deepEqual(state.crateIds,[current.id]);
  assert.equal(state.discogsInstanceMap[current.id],123);
});

test("matching two sides narrows an edition without declaring an unknown variant verified",()=>{
  const {api}=launch(), initial=releaseInfo(example), other=releaseInfo({...example,id:2});
  const clues={sideA:"GL31-A1",sideB:"31B3",initial};
  assert.match(api.explain(clues),/#1 \(1971\)/);
  assert.match(api.explain({...clues,other}),/Both displayed editions/);
  assert.match(api.explain({...clues,sideA:"31B3"}),/No displayed/);
  assert.match(api.explain({...clues,sideA:"CS-X"}),/No displayed/);
});
test("an unverified scan survives a cold start with its original clues and private photo",async()=>{
  const {api,html,click}=launch();
  const k=api.storageKey();
  html[k]=JSON.stringify([{album:{id:"scan-z",title:"In Orbit",artist:"The Stars",releaseId:"1",pressingUnconfirmed:true},
    clues:["GL-31-A","B 2"],images:["data:image/jpeg;base64,YWJj"]}]);
  click("review-0");
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(html.output,/value="GL-31-A"/);
  assert.match(html.output,/data:image\/jpeg;base64,YWJj/);
  click("save");
  const rows=JSON.parse(html[k]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].album.id,"scan-z");
  assert.equal(rows[0].album.pressingUnconfirmed,true);
  assert.equal(rows[0].images.length,1);
});
test("guest pressing reviews are private from an account named local",()=>{
  const {api,state,click}=launch();
  state.username="";
  click("save");
  assert.match(api.queue(),/In Orbit/);
  state.username="local";
  assert.equal(api.queue(),"");
  state.username="";
  assert.match(api.queue(),/In Orbit/);
});
