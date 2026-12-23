import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import session, {articleData,pressingData,sourceMatch} from '../netlify/functions/session.mjs';

test('record credits use exact side positions and keep album-only credits off tracks',()=>{
  const record=pressingData({id:42,title:"Test",tracklist:[
    {title:"Side A",type_:"heading"},
    {position:"A1",title:"Song 1"},
    {position:"A2",title:"Song 2",extraartists:[{name:"Player (3)",role:"Piano"}]},
    {position:"B1",title:"Song 3"}],
    extraartists:[{name:"Engineer",role:"Producer"},{name:"Writer",tracks:"A1 to A2",role:"Composer"},
      {name:"Ambiguous",tracks:"2-3",role:"Guest"}]});
  assert.deepEqual(record.tracks.map(t=>t.people.map(p=>p.name)),[['Writer'],['Player','Writer'],[]]);
  assert.equal(record.people.length,3);
  assert.equal(record.tracks[0].side,'A1');
});
test('same-title albums, songs and disambiguation pages are distinct',()=>{
  const page={title:'Moon (album)',extract:'Moon is an album by Fictional Group.'};
  assert(sourceMatch(page,"Moon","Fictional Group","album"));
  assert(!sourceMatch(page,"Moon","Fictional Group","track"));
  assert(!sourceMatch(page,"Moon","Other Band","album"));
  assert(!sourceMatch({...page,pageprops:{disambiguation:''}},"Moon","Fictional Group","album"));
});
test('historical context and dates only come from relevant archive passages',()=>{
  const w=articleData({title:"Test",pageid:25,extract:'An album recorded in 1980.\n== Recording ==\nThe sessions were held in a neighborhood where the band had met only months earlier.\nThe economic crisis postponed plans for the second studio visit by the entire group.\n== Awards ==\nThe album went on to receive a number of significant honors in 2011.'},'album');
  assert.deepEqual(w.context.map(x=>x.topic),['Local scene','Money & work']);
  assert.deepEqual(w.timeline.map(x=>x.date),['1980']);
  assert.match(w.url,/curid=25/);
});
test('absent article for obscure record falls through to documented artist profile',async t=>{
  t.mock.method(globalThis,"fetch",async url=>{
    if(url.includes('/releases/42'))return Response.json({id:42,title:'Rare',artists:[{id:91,name:'Band A'}],tracklist:[{title:'Song'}]});
    if(url.includes('/artists/91'))return Response.json({name:'Band A',profile:'Artist from the local scene',members:[{name:'Ben'}]});
    return Response.json({});
  });
  const r=await session(new Request("https://example.org/?artist=Band+A&title=Rare&release=42"));
  const result=await r.json();
  assert.equal(result.album,null);
  assert.equal(result.profile.intro,"Artist from the local scene");
  assert.deepEqual(result.profile.members,["Ben"]);
  assert.equal(result.profile.url,'https://www.discogs.com/artist/91');
});

const script=fs.readFileSync(new URL('../side-a/listen.js',import.meta.url),'utf8');
const a={id:'sample',artist:'Band A',title:'Rare',tracks:[{title:'Song A',side:"A1"},{title:'Song B',side:"B1"}]};
function init(){
  const store={},listeners={},root={querySelectorAll:()=>[],querySelector:()=>null,contains:()=>false},viewport={scrollTop:0};
  const window={addEventListener:(e,fn)=>{listeners[e]=fn}};
  const state={activeTab:"listen",crateIds:["sample"],username:"a",following:[],sharedFeed:[]};
  const ctx={window,document:{getElementById:id=>id==="ls"?root:id==="app-viewport"?viewport:null,addEventListener:window.addEventListener},
    localStorage:{getItem:k=>store[k],setItem:(k,v)=>{store[k]=v}},state,navigator:{onLine:true},ALBUMS:{sample:a},
    fetch:async url=>({ok:true,json:async()=>url.includes('track=')?{}:{ok:true,bio:{intro:"Documented artist biography",url:"https://en.wikipedia.org/?curid=25"}}}),
    VINYL_FALLBACK_SVG:"fallback",shelfIdentity:()=>({}),canCallCloudApi:()=>true,
    escapeHtml:v=>String(v).replace(/</g,"&lt;"),render:()=>{window.renderListening();window.bindListening();},
    URLSearchParams,AbortSignal,setTimeout,clearTimeout};
  vm.runInNewContext(script,ctx);
  const click=ls=>root.onclick({target:{closest:()=>({dataset:{ls}})}});
  return {ctx,window,store,state,click,root,listeners};
}
test('artist-first room, track selection, private monthly sleeve, and listener isolation',async()=>{
  const {window,click,store,state}=init();
  window.openListening(a);
  await new Promise(resolve=>setImmediate(resolve));
  const html=window.renderListening();
  assert.match(html,/Artist profile/);
  assert.match(html,/Documented artist biography/);
  assert.match(html,/Flip →/);
  assert.doesNotMatch(html,/Listening prompt/);
  assert.deepEqual(store,{});
  click("next");
  assert.match(window.renderListening(),/<h1>Song B<\/h1>/);
  click("play");click("play");
  assert.equal(JSON.parse(store["eg.studio.v1.a"]).counts['banda/rare'].count,1);
  state.username="b";
  assert.doesNotMatch(window.renderListening(),/This month’s sleeve/);
});
test('curated track and history cards render with source links, never arbitrary HTML',()=>{
  const {window}=init();
  window.egLibraryNotes=()=>({story:'A studio story',tracks:[{title:'Song B',story:'A song story',cue:'A listening cue'}]});
  window.egHistory=()=>({scene:'Local context',voices:"<iframe>",sources:[{url:"javascript:bad",title:"bad"},{url:"https://example.org",title:"Good"}]});
  window.openListening(a,"Song B");
  const html=window.renderListening();
  assert.match(html,/A song story/);assert.match(html,/A listening cue/);
  assert.match(html,/The world around the record/);assert.match(html,/https:\/\/example.org/);
  assert.doesNotMatch(html,/javascript:|<iframe>/);
});
test('mic starts only by consent, stops during a permission request and never follows a departed view',async()=>{
  const {ctx,window,click,state}=init();
  let start=0,stop=0,resolve;
  window.MediaRecorder=class{};
  ctx.navigator.mediaDevices={getUserMedia:()=>new Promise(next=>{start++;resolve=next;})};
  ctx.confirm=()=>false;
  window.openListening(a);click("follow");
  assert.equal(start,0);
  ctx.confirm=()=>true;
  click("follow");
  assert.equal(start,1);
  state.activeTab="crate";window.bindListening();
  resolve({getTracks:()=>[{stop(){stop++;}}]});
  await new Promise(res=>setImmediate(res));
  assert.equal(stop,1);
});

test('album rating references preserve source scales, exclude unknowns, and do not manufacture grades',async()=>{
  const {publishedScores}=await import('../netlify/functions/session.mjs');
  const raw='{{Album ratings\n| MC = 74<ref name="mc" />\n| rev1 = [[A music magazine|Mag]]\n| rev1score = {{Rating|4.5|5}}<ref>{{cite web |url=https://example.org/mag | title=Review }}</ref>\n|rev2=[[Robert Christgau]] |rev2Score=A−<ref name=crit/>\n| rev3 = Unknown | rev3score = positive | rev4=Elsewhere | rev4score={{bad template|4}} }}\n<ref name="mc">{{Cite web|url=https://example.org/meta}}</ref>\n<ref name=crit>[https://example.org/review Author]</ref>';
  assert.deepEqual(publishedScores(raw),[
    {critic:'Metacritic',score:'74/100',url:'https://example.org/meta'},
    {critic:'Mag',score:'4.5/5',url:'https://example.org/mag'},
    {critic:'Robert Christgau',score:'A-',url:'https://example.org/review'}
  ]);
  assert.deepEqual(publishedScores('{{Album ratings|rev1=Example|rev1score=10/10'),[]);
});

test('album criticism, a tour and musician responses appear only with matching source passages',()=>{
  const page={title:"Sample", pageid:22,extract:"Album.\n== Background ==\nThe band recorded the tracks shortly after coming home from an extended tour of the West Coast.\n== Critical reception ==\nA music critic praised the engineering of this particularly ambitious album in her weekly column.\n== Legacy ==\nA pianist cited the record as a direct influence on several pieces he wrote during this period."};
  const data=articleData(page,'album');
  assert.deepEqual(data.reception.map(n=>n.topic),['Critical reception','Musicians’ responses','On the road']);
  assert.deepEqual(data.scores,[]);
});

test('Listen reads album and song research and credits curated reviewers',async()=>{
  const {window}=init(),queries=[];
  window.egResearch={get:async query=>{queries.push(query);return {ok:true};}};
  window.egCritics=()=>[{critic:'Reviewed here',score:'8/10',url:'https://example.org/review'}];
  window.openListening(a);
  await new Promise(resolve=>setImmediate(resolve));
  const html=window.renderListening();
  assert.match(html,/Reviewed here/);assert.match(html,/8\/10/);
  assert.equal(queries[0].title,'Rare');assert.equal(queries[1].track,'Song A');
});
test('saved song controls retain the requested track across editions',async ()=>{
  const {window,click}=init();
  let saved="";
  window.egSongs={has:(_a,t)=>saved===t,toggle:(_a,t)=>{saved=t;},html:()=>"<div>Saved song list</div>"};
  window.egResearch={get:async()=>({ok:true,data:{tracks:[{title:"An unrelated song"}]}})};
  assert.match(window.renderListening(),/Saved song list/);
  window.openListening(a,'Song B');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(window.renderListening(),/Outside this listing/);
  click('save-song');
  assert.equal(saved,'Song B');assert.match(window.renderListening(),/Song saved/);
});

test('press bibliography selects public citations and drops non-web, private, malformed and duplicate links',async()=>{
  const {pressLinks,linkedScene}=await import('../netlify/functions/session.mjs');
  const citation='{{cite web|url=https://press.example/interview|work=[[News (magazine)|News]]|title=Interview with A|date=April 1974}}';
  const text='{{Infobox album\n|genre = [[Psychedelic rock|psych]]\n| title = Test\n}}\n'+citation+citation+
    '{{cite web|url=https://reviews.example/reviews/test|title=Album review|year=1985}}'+
    ['javascript:alert(1)','file:///tmp/test','http://localhost/','http://127.0.0.1/a','https://evil@site.org/foo','not a URL']
      .map(url=>'{{cite web |title=Ignore this |url='+url+'}}').join('')+'{{cite web|url=https://incomplete.example|title=Never complete';
  assert.deepEqual(pressLinks(text),[
    {url:'https://press.example/interview',publisher:'News',kind:'Interview',title:'Interview with A',date:'April 1974'},
    {url:'https://reviews.example/reviews/test',publisher:'reviews.example',kind:'Review',title:'Album review',date:'1985'}
  ]);
  assert.equal(linkedScene(text),'Psychedelic rock');
  assert.equal(linkedScene('The text mentions [[Psychedelic rock]] only in passing.'),'');
  assert.equal(linkedScene('|genre=[[Something else]]\n|title=[[Psychedelic rock]]'),'');
  assert.deepEqual(pressLinks(null),[]);assert.equal(linkedScene(55),'');
  assert(!sourceMatch({extract:[]},'Test','Artists','album'));
  assert.deepEqual(articleData({extract:null},'album').citations,[]);
});

test('scene background uses only the genre actually linked in an identified album, and caches it',async t=>{
  let genreCalls=0;
  const lead='Example is a studio album by The Fictional Group, released in 1969.';
  const paragraph='The example scene began during a series of live club nights in a city by the sea.';
  t.mock.method(globalThis,'fetch',async href=>{
    const url=new URL(href), q=url.searchParams;
    assert.equal(url.hostname,'en.wikipedia.org');
    if(q.get('titles')==='Psychedelic rock'){
      genreCalls++;
      return Response.json({query:{pages:{88:{pageid:88,title:'Psychedelic rock',extract:'Genre.\n== Origins ==\n'+paragraph}}}});
    }
    const pages=q.get('titles')?.startsWith('Example')||q.has('pageids')?{
      74:{pageid:74,title:'Example (album)',extract:lead,revisions:[{slots:{main:{'*':'| genre = [[Psychedelic rock]]\n| label = Example'}}}]}
    }:{};
    return Response.json({query:{pages}});
  });
  for(let j=0;j<2;j++){
    const res=await session(new Request("https://example.org/?artist=The+Fictional+Group&title=Example&listed=1"));
    const data=await res.json();assert.equal(data.scene.text,paragraph);assert.match(data.scene.url,/curid=88/);
  }
  assert.equal(genreCalls,1);
});
test('songs from a friend keep the invitation visible on the matching track',()=>{
  const {window,click}=init();
  window.egCuts={banner:(album,track)=>album.title==='Rare'&&track==='Song B'?'<aside>Watch for the drums</aside>':''};
  window.openListening(a,'Song B');
  assert.match(window.renderListening(),/Watch for the drums/);
  click("prev");assert.doesNotMatch(window.renderListening(),/Watch for the drums/);
});


test('the Hendrix archive and Blender links identify one review and other writers stay visible',async()=>{
  const {ctx,window}=init();
  vm.runInNewContext(fs.readFileSync(new URL('../side-a/history.js',import.meta.url),'utf8'),ctx);
  ctx.fetch=async()=>({ok:true,json:async()=>({ok:true,album:{url:"https://example.org/album",scores:[
    {critic:"Blender",score:"3/5",url:"http://www.robertchristgau.com/xg/cdrev/hendrix-ble.php"},
    {critic:"Blender",score:"3/5",url:"https://example.org/second-review"},
    {critic:"Robert Christgau",score:"3/5",url:""}
  ]}})});
  window.openListening({...a,artist:"The Jimi Hendrix Experience",title:"Axis: Bold as Love"});
  await new Promise(resolve=>setImmediate(resolve));
  const html=window.renderListening();
  assert.match(html,/Jane Scott/);
  assert.match(html,/Robert Christgau · Blender/);
  assert.doesNotMatch(html,/hendrix-ble/);
  assert.match(html,/second-review/);
  assert.equal(html.match(/<strong>3\/5<\/strong>/g)?.length,2);
});

test('a tab round trip restores the selected song, expanded passages and reading position',()=>{
  const {ctx,window,click,state,root,listeners}=init();
  const article={open:true,dataset:{fold:"artist"}};
  const viewport=ctx.document.getElementById("app-viewport");
  root.querySelectorAll=()=>[article];
  window.openListening(a);click('next');
  viewport.scrollTop=522;listeners.click();
  state.activeTab="crate";window.bindListening();
  article.open=false;viewport.scrollTop=0;
  state.activeTab="listen";window.bindListening();
  assert.equal(article.open,true);
  assert.equal(viewport.scrollTop,522);
  assert.match(window.renderListening(),/<h1>Song B<\/h1>/);
  state.username="different";window.renderListening();
  assert.doesNotMatch(window.renderListening(),/Song B/);
});

test('Store and Listen round trip preserves price, grade and song',()=>{
  const {ctx,window,state,click}=init();
  const visit={store:true,price:"14.75",grade:"vgPlus"};
  const original=ctx.document.getElementById;
  let control;
  ctx.document.getElementById=id=>id==="store-details"?{after:el=>control=el}:original(id);
  ctx.document.createElement=()=>({});
  ctx.shopping=()=>visit;state.selectedAlbumId=a.id;state.activeTab="story";
  window.bindListening();control.onclick();click('next');
  assert.match(window.renderListening(),/Store ↗/);
  click("record");assert.equal(state.activeTab,"story");
  assert.equal(visit.price,"14.75");assert.equal(visit.grade,"vgPlus");
  control.onclick();
  assert.equal(state.activeTab,"listen");assert.match(window.renderListening(),/<h1>Song B<\/h1>/);
});

test('recommendations keep streaming secondary, identify friends, and recover from a removed genre',()=>{
  const {ctx,window,root,state}=init();
  ctx.ALBUMS.r={title:"Folk",artist:"Band A",genre:"Acoustic",id:"r"};
  ctx.ALBUMS.j={title:"Late",artist:"Band C",genre:"Cool Jazz",id:"j"};
  ctx.streamingAlbumUrl=x=>"https://stream.example/"+x.id;
  state.crateIds.push("r","j");
  window.egListenLater=()=>[{id:"x",title:"Early",artist:"Band D",by:"Dad"}];
  ctx.render();assert.match(window.renderListening(),/Unwind/);
  root.onchange({target:{id:"ls-genre",value:"Cool Jazz"}});
  state.crateIds.pop();
  assert.match(window.renderListening(),/Any genre/);
  window.openListening(a);
  const html=window.renderListening();
  assert.match(html,/Saved from Dad/);
  assert.match(html,/Stream Folk/);
  assert.match(html,/Another session with Band A/);
});

test('monthly artwork combines the actual shelf jacket, a fallback mark, and the listener’s caption',async()=>{
  const {ctx,window,click,state}=init();
  const saved=[],paint=[],lines=[];
  const canvas={getContext:()=>({fillText:t=>lines.push(t),drawImage:img=>paint.push(img),fillRect(){},arc(){},fill(){},stroke(){},beginPath(){}}),toDataURL:()=>"data:image/png;base64,abc"};
  ctx.document.createElement=tag=>tag==="canvas"?canvas:{click(){saved.push(this.download);}};
  ctx.loadCanvasImageSafe=async src=>src;
  const album={title:"Folk",artist:"Band C",genre:"Acoustic",id:"r",cover:"https://example.org/sleeve.jpg"};
  ctx.ALBUMS.r=album;state.crateIds.push("r");
  window.openListening(a);click("play");window.openListening(album);click("play");
  click("home");ctx.document.getElementById("ls").oninput({target:{id:"ls-line",value:"Late night"}});
  click("export");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(canvas.width,canvas.height);assert.deepEqual(paint,[album.cover]);assert.equal(saved.length,1);
  assert(lines.includes("Late night"));assert(lines.includes("Rare"));assert(lines.includes("Folk"));
});
test("silent vinyl breaks quiet the room while leaving the stop control active",async()=>{
  const {ctx,window,click}=init();
  const timers=[];
  let stopped=0;
  ctx.confirm=()=>true;
  ctx.setTimeout=fn=>timers.push(fn);
  window.AudioContext=class{
    state="running";
    createAnalyser(){return {fftSize:32,getByteTimeDomainData:a=>a.fill(128)};}
    createMediaStreamSource(){return {connect(){}};}
    close(){return Promise.resolve();}
  };
  window.MediaRecorder=class{};
  ctx.navigator.mediaDevices={getUserMedia:async()=>({getTracks:()=>[{stop(){stopped++;}}]})};
  window.openListening(a);click("room");click("follow");
  await new Promise(r=>setImmediate(r));
  await timers.shift()();
  const room=window.renderListening();
  assert.match(room,/ls-rest/);assert.match(room,/Stop mic/);assert.match(room,/Quiet room/);
  click("follow");assert.equal(stopped,1);assert.doesNotMatch(window.renderListening(),/ls-rest/);
});
test("dated songs and archived personnel survive the listening room handoff",async()=>{
  const {window,click}=init();
  window.egResearch={get:async q=>q.track?{}:{ok:true,archive:{references:4,total:2,tracks:1,level:'session'},
    album:{timeline:[{date:"1962",event:"The band recorded Song B with the visiting pianist."}]},
    tracks:[{title:"Song B",artist:a.artist,passage:"The archive account for this track."}]}};
  window.openListening(a);
  await new Promise(r=>setImmediate(r));
  const page=window.renderListening();
  assert.match(page,/1 of 2 songs with stories/);assert.match(page,/data-ls="date-1"/);
  click("date-1");
  assert.match(window.renderListening(),/The archive account for this track/);
});
