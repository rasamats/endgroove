import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const script=fs.readFileSync(new URL("../side-a/refine.js",import.meta.url),"utf8");
function setup(){
  const listeners={}, requests=[], answer={parentNode:{querySelector:()=>({})}},show={short:false},state={username:"",activeTab:"scan"};
  const poster={querySelector:()=>null,classList:{toggle:(_name,v)=>show.short=v}};
  const window={};
  vm.runInNewContext(script,{window,state,
    document:{querySelector:()=>poster,addEventListener:(type,fn)=>listeners[type]=fn,getElementById:id=>id==="eg-answer"?answer:null},
    escapeHtml:v=>String(v).replaceAll("<","&lt;"),dispatchChatToAgent:async msg=>{requests.push(msg[0].text);return "Answer here";}
  });
  return {listeners,requests,api:window.egRefine,answer,show,state};
}
test("First arrival keeps the full poster until the next visit",()=>{
  const {api,show,state}=setup();
  assert.equal(show.short,false);api.afterRender();assert.equal(show.short,false);
  state.activeTab="crate";api.afterRender();assert.equal(show.short,false);
  state.activeTab="scan";api.afterRender();assert.equal(show.short,true);
  state.username="other";api.afterRender();assert.equal(show.short,false);
});
test("In-record questions include only public details and wait for user submission",async()=>{
  const {api,listeners,requests,answer}=setup();
  const album={title:"An album",artist:"Artist",label:"Record label",catalogNo:"EX 19",notes:"PRIVATE",photo:"PRIVATE"};
  assert.match(api.ask(album),/Which pressing/);
  assert.match(api.ask(album,{title:"An opening track",side:"A1",people:[{name:"Pianist",role:"Keys",note:"PRIVATE"}]}),/Who’s playing/);
  listeners.input({target:{id:"eg-prompt",value:"What else did they play?"}});
  assert.equal(requests.length,0);
  await listeners.submit({preventDefault(){},target:{id:"eg-in-record",querySelector:()=>({})}});
  assert.match(requests[0],/EX 19.*An opening track|An opening track.*EX 19/);
  assert.match(requests[0],/Pianist/);assert.match(requests[0],/What else/);
  assert.doesNotMatch(requests[0],/PRIVATE/);assert.equal(answer.textContent,"Answer here");
});
test("Late song credits update the context while keeping the typed draft",async()=>{
  const {api,listeners,requests,state}=setup();
  const a={id:"lp",title:"Album",artist:"Band"};
  api.ask(a,{title:"Side two"});
  listeners.input({target:{id:"eg-prompt",value:"Which instrument?"}});
  const updated=api.ask(a,{title:"Side two",side:"B1",people:[{name:"Player",role:"Piano"}]});
  assert.match(updated,/Which instrument/);assert.match(updated,/B1/);
  await listeners.submit({preventDefault(){},target:{id:"eg-in-record",querySelector:()=>({})}});
  assert.match(requests[0],/Player · Piano/);
  state.username="somebody";
  assert.doesNotMatch(api.ask(a,{title:"Side two"}),/Which instrument/);
});

test("Record overflow keeps the primary action and moves original buttons only once",()=>{
  function node(tag="div",id=""){
    return {tagName:tag.toUpperCase(),id,children:[],setAttribute(){},
      append(...nodes){for(const child of nodes){child.remove();this.children.push(child);child.parentElement=this;}},
      remove(){const p=this.parentElement;if(p)p.children.splice(p.children.indexOf(this),1);},
      querySelector:()=>row.children.find(v=>v.className==="eg-extra"),
      querySelectorAll(){return this.children;},contains(el){return this.children.includes(el);}};
  }
  const window={},state={username:"owner",activeTab:"story",selectedAlbumId:"1"};
  const row=node(),rating=node(),shares=node(),share=node("button","story-share-social-btn");
  const listen=node("button"),want=node("button"),save=node("button","save-crate-btn");
  shares.append(share);rating.append(shares);row.append(listen,save,want);
  const document={querySelector:s=>s.startsWith("#story-view")?row:null,createElement:node,addEventListener(){},
    getElementById:id=>id===share.id?share:id==="story-user-rating"?rating:null};
  vm.runInNewContext(script,{window,state,document});
  window.egRefine.afterRender();
  assert.equal(row.children.length,2);assert.equal(row.children[0],listen);
  const menu=row.children[1];
  assert.equal(menu.className,"eg-extra");
  assert.deepEqual(menu.children[1].children,[save,want,share]);
  assert.equal(rating.children.length,0);
  row.children=[];state.selectedAlbumId="2";
  const compare=node("button","compare-pressings-btn");
  row.append(node("button"),compare);
  window.egRefine.afterRender();
  assert.equal(row.children[0],compare);
});
