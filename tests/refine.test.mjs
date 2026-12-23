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
