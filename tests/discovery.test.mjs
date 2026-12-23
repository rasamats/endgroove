import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

function setup(motion = true) {
  const events = {};
  class Image {
    isConnected = true;
    src = "https://example.test/cover.jpg";
    matches() { return true; }
    fades = 0;
    animate() { this.fades++; }
  }
  const ctx = {
    window: {}, HTMLImageElement: Image, matchMedia: () => ({matches: motion}),
    document: {
      addEventListener(event, fn) { events[event] = fn; },
      createElement() {
        return { children: [], dataset: {}, setAttribute() {}, append(...args) { this.children.push(...args); } };
      }
    },
  };
  vm.runInNewContext(fs.readFileSync(new URL("../side-a/discovery.js", import.meta.url), "utf8"), ctx);
  return {Image, events, ...ctx.window.egDiscovery};
}

test("A cover fades only the first time its URL loads and respects reduced motion", () => {
  const { Image, events } = setup();
  const first = new Image(), redraw = new Image();
  events.load({target: first});
  events.load({target: redraw});
  assert.equal(first.fades, 1);
  assert.equal(redraw.fades, 0);
  const reduced = setup(false), next = new reduced.Image();
  reduced.events.load({target:next});
  assert.equal(next.fades, 0);
});

test("Store rolls only changed digits, retaining the exact USD label for screen readers", () => {
  let children;
  const comparison = {
    value: "$12.50 under your limit",
    querySelector(key) {
      return key !== ".sa-rec-limit" ? null : {
        textContent: this.value, querySelector: () => null,
        replaceChildren(...args) { children = args; },
      };
    },
    set innerHTML(value) { this.value = value; }
  };
  setup().refreshPrices(comparison, "$10.50 under your limit");
  assert.equal(children[0].textContent, "$10.50 under your limit");
  const digits = children[1].children[1].children;
  assert.equal(digits[0], "1");
  assert.equal(digits[1].children[0].dataset.from, "2");
  assert.equal(digits[1].children[0].textContent, "0");
  children = null;
  setup(false).refreshPrices(comparison, "$9.50 under your limit");
  assert.equal(children, null);
  assert.equal(comparison.value, "$9.50 under your limit");
});

// Feed snapshots must work on a new account, before the visitor has loaded any public profile.
function socialApp() {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const buttons={}, store=new Map(), published=[], played=[];
  const ctx=vm.createContext({
    state:{username:"lee",crateIds:[],manualLookupResults:[]},ALBUMS:{},CLASSIC_ALBUM_IDS:[],VINYL_FALLBACK_SVG:"",
    document:{hidden:false,addEventListener(){},querySelectorAll:()=>[],getElementById:()=>({
      addEventListener:(k,f)=>{buttons[k]=f;}
    })},
    URL,location:new URL("https://example.org/?profile=someone"),navigator:{},prompt:()=>"Hear the piano <here>.",
    window:{addEventListener:(k,f)=>{buttons[k]=f;},egResearch:{scan(){}}},
    localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},
    clearTimeout(){},setTimeout(){},render(){},showToast(){},copyText:async url=>{published.push(url);return true;},
    openListening:(a,t)=>played.push([a,t]),shopping:()=>({wants:new Map()})
  });
  for(const fn of ["normalizeAlbum","sanitizeUsername","escapeHtml","shelfStorageKey","shelfIdentity","discogsReleaseNumber",
    "parseDiscogsIdFromUrl","normalizeArtistTitleKey","shopItem","shopKey","discogsSearchUrl","buildShelfLookup",
    "availableEditionId","albumFromSearchHit"]) {
    vm.runInContext(html.match(new RegExp("^    function "+fn+"\\([\\s\\S]*?^    }","m"))[0],ctx);
  }
  for(const name of ["social","cuts"]) vm.runInContext(fs.readFileSync(new URL("../side-a/"+name+".js",import.meta.url),"utf8"),ctx);
  ctx.window.openListening=ctx.openListening;
  ctx.window.egCuts.start();
  return {ctx,api:ctx.window.egSocial,buttons,played,published};
}
test("a new visitor can save an unseen post to Listen later without adding a copy or losing attribution",()=>{
  const {ctx,api,buttons}=socialApp();
  const post={username:"sam",artist:"Artist",title:"LP",albumId:"discogs-123"};
  const a=api.albumForPost(post);
  assert.equal(a.discogs.releaseId,"123");
  assert.ok(a.pressingUnconfirmed);
  assert.equal(api.albumForPost(post),a);
  buttons.click({target:{closest:()=>({dataset:{egLater:a.id,by:"sam"}})}});
  assert.equal(ctx.window.egListenLater()[0].by,"sam");
  assert.equal(ctx.state.crateIds.length,0);
  ctx.state.username="other";
  assert.equal(ctx.window.egListenLater().length,0);
});
test("matching local IDs with different release IDs stay separate when comparing two public shelves",()=>{
  const {ctx,api}=socialApp();
  const a={id:"discogs-123",artist:"Artist",title:"LP",discogs:{releaseId:"99",masterId:"2"}};
  ctx.ALBUMS[a.id]=a;
  ctx.state.crateIds.push(a.id);
  const profile=api.remapProfile({username:"sam",crateIds:[a.id],albumRatings:{[a.id]:4},albumCrateMap:{[a.id]:"q"},
    importedAlbums:{[a.id]:{...a,discogs:{releaseId:"123",masterId:"2"},privateNote:"secret"}}});
  const [id]=profile.crateIds;
  assert.notEqual(id,a.id);
  assert.equal(profile.albumRatings[id],4);
  assert.equal(profile.albumCrateMap[id],"q");
  Object.assign(ctx.ALBUMS,profile.importedAlbums);
  assert.equal(ctx.ALBUMS[a.id].discogs.releaseId,"99");
  assert.equal(ctx.ALBUMS[id].discogs.releaseId,"123");
  assert.equal(ctx.ALBUMS[id].privateNote,undefined);
  assert.match(ctx.window.egCuts.compare(profile,[id]).html,/Different pressings <b>1<\/b>/);
});
test("a song link opens its track with the original note and leaves private copy fields out",async()=>{
  const {ctx,buttons,published,played}=socialApp();
  await ctx.window.egShareTrack({title:"Album", artist:"Singer", paid:29,privateNote:"private"},"Tune");
  const url=new URL(published[0]);
  assert.equal(url.search,"");
  assert.doesNotMatch(decodeURIComponent(url.hash),/private|paid/);
  ctx.location=url;
  buttons.hashchange();
  const [album,track]=played[0];
  assert.equal(track,"Tune");
  assert.match(ctx.window.egCuts.banner(album,track),/piano &lt;here&gt;/);
  assert.equal(ctx.window.egCuts.banner(album,"another"),"");
});
