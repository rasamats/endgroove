import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {handleSocialRequest} from "../netlify/functions/social.mjs";
import {handleShelfRequest} from "../netlify/functions/shelf.mjs";
import {signToken} from "../netlify/functions/auth.mjs";

const memory = init=>({data:{...init},async get(k){return this.data[k];},async setJSON(k,v){this.data[k]=v;}});
function setup() {
  const auth = memory({A:{id:"A",handle:"jay"},B:{id:"B",handle:"mary"}});
  const shelfStore=memory({
    _public_directory:{mary:{username:"mary",profilePublic:true},hidden:{username:"hidden",profilePublic:true}},
    hidden:{username:"hidden",profilePublic:false,following:["jay"]},
    mary:{username:"mary",profilePublic:true,following:["jay"],crateIds:["r"],albumRatings:{r:5,secret:2},
      crates:[{id:"1",name:"Jazz",note:"secret"}],importedAlbums:{r:{title:"Someday",discogs:{releaseId:"123"},
      pricePaid:20,note:"secret",cover:"data:image/png;base64,secret",pressing:{matrixValues:["A1"],private:"secret"}},secret:{title:"No"}}}
  });
  const feedStore=memory({});
  const opts={shelfStore,feedStore,storeFactory:()=>auth};
  const call=(payload,sub="A")=>handleSocialRequest(new Request("https://example.com/.netlify/functions/social",{
    method:"POST",headers:sub?{Authorization:"Bearer "+signToken({sub})}:{},
    body:JSON.stringify({username:"jay",targetUsername:"mary",...payload})
  }),opts);
  return {call,opts,shelfStore,feedStore};
}
test("visitor responses omit private or unshelved data and retain matrix evidence", async()=>{
  const {opts,shelfStore,call}=setup();
  const social=await handleSocialRequest(new Request("https://example.com/.netlify/functions/social?action=profile&user=mary"),opts);
  const legacy=await handleShelfRequest(new Request("https://example.com/.netlify/functions/shelf?public=1&user=mary"),{store:shelfStore});
  const profile=(await social.json()).profile;
  assert.deepEqual(profile,await legacy.json());
  assert.doesNotMatch(JSON.stringify(profile),/secret|pricePaid|following/);
  assert.deepEqual(profile.importedAlbums.r.pressing.matrixValues,["A1"]);
  const owners=async()=>(await (await call({action:"owners",releaseId:"123"})).json()).owners;
  assert.equal((await owners())[0].allowQuestions,undefined);
  shelfStore.data.mary.allowQuestions=true;
  assert.equal((await owners())[0].allowQuestions,true);
});
test("signed-in blocks, public followers, and reports require the correct session",async()=>{
  const {call,feedStore}=setup();
  assert.equal((await call({action:"getblockedusers"},"")).status,401);
  assert.equal((await call({action:"blockuser"},"B")).status,403);
  assert.equal((await call({action:"blockuser",targetUsername:"jay"})).status,400);
  const followers=async()=>(await (await call({action:"followers"})).json()).followers;
  assert.deepEqual(await followers(),["mary"]);
  assert.equal((await call({action:"blockuser"})).status,200);
  assert.deepEqual(await followers(),[]);
  assert.deepEqual((await (await call({action:"getblockedusers"})).json()).blockedUsers,["mary"]);
  assert.equal((await call({action:"unblockuser"})).status,200);
  assert.deepEqual(await followers(),["mary"]);
  assert.equal((await call({action:"reportcontent",details:""})).status,400);
  const report=await (await call({action:"reportcontent",reporter:"fake",details:"A record",postId:"one"})).json();
  assert.equal(feedStore.data["moderation_reports/"+report.reportId].reporter,"jay");
  assert.equal(feedStore.data["moderation_reports/"+report.reportId].postId,"one");
});
test("Mark read is per-account and keeps shared posts, prior spins and transfers",()=>{
  const safety=fs.readFileSync(new URL("../side-a/safety.js",import.meta.url),"utf8");
  const memory={}, state={username:"jay", sharedFeed:[{username:"mary",createdAt:1}],recentSpins:[1]};
  const ctx=vm.createContext({state,window:{},document:{addEventListener(){}},localStorage:{
    setItem:(k,v)=>memory[k]=v,getItem:k=>memory[k]},escapeHtml:String, render(){},showToast(){}});
  vm.runInContext(safety,ctx);
  const api=ctx.window.egSafety;
  assert.ok(api.unread(state.sharedFeed[0]));
  api.markRead();
  assert.equal(api.unread(state.sharedFeed[0]),false);
  assert.equal(state.sharedFeed.length,1);
  assert.equal(state.recentSpins.length,1);
  state.username="newuser";
  assert.ok(api.unread(state.sharedFeed[0]));
  assert.ok(api.visibleTransfer({status:"accepted"}));
});
