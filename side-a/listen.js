// Listen has its own selection. A new sound match never edits the shelf,
// marks a purchase, starts a public spin, or changes a pressing.
(() => {
  const esc = s => escapeHtml(String(s ?? ""));
  const key = s => String(s || "").toLowerCase().normalize("NFKD").replace(/\p{M}/gu,"").replace(/[^\p{L}\p{N}]/gu,"");
  const songKey = s => key(String(s||"").replace(/^part\s+(?:[ivx]+|\d+)\s*[-:–.]\s*/i,"").replace(/\s*[(\[]?(?:[-–]\s*)?(?:(?:19|20)\d\d\s+)?remaster(?:ed)?(?:\s+(?:19|20)\d\d)?[)\]]?$/i,""));
  const identity = a => key(a?.artist)+"/"+key(a?.title);
  const list = a => Array.isArray(a) ? a : [];
  const shelf = () => state.crateIds.map(id => ALBUMS[id]).filter(Boolean);
  const own = a => shelf().find(other=>identity(other)===identity(a));
  const viewport = () => document.getElementById("app-viewport");
  const byId = id => document.getElementById(id);
  const trackLabel = t => [t?.side,t?.title,t?.length].filter(Boolean).join("  ·  ");
  const sourceLink = (url,label) => /^https?:\/\//i.test(url||"") ? '<a target="_blank" rel="noopener noreferrer" href="'+esc(url)+'">'+esc(label)+' ↗</a>' : "";
  const button = (cmd,label,style="",extra="") => '<button type="button" data-ls="'+esc(cmd)+'" class="'+style+'" '+extra+'>'+esc(label)+'</button>';
  const frame = (title,content,id,open=false) => content?'<details data-fold="'+id+'" '+(open?'open':'')+'><summary>'+esc(title)+'</summary><div>'+content+'</div></details>':"";
  const tag = text => '<span class="ls-tag">'+esc(text)+'</span>';
  const p = text => text?'<p>'+esc(text)+'</p>':"";
  // A little printed sleeve for entries without catalogue artwork. Never imply
  // this is the actual jacket or use it as evidence about a pressing.
  function sleeve(a){
    const seed=Array.from(identity(a)).reduce((n,c)=>(n*31+c.codePointAt(0))>>>0,7);
    const palette=["#f67529","#154936","#267e83","#75353a","#2d4b8c","#c56845","#edaa3c"];
    const ink=palette[seed%palette.length], paper=["#faf6d3","#fbd49e","#e4dfa8","#9cd7bd"][seed%4];
    const style=seed%3;
    const pattern=Array.from({length:8},(_,i)=>style===0?
      `<circle cx="44" cy="47" r="${6+i*7}" fill="none" stroke="${paper}" stroke-width="3"/>`:
      style===1?`<path d="M${i*17-40} 0l40 50 -40 50" fill="none" stroke="${paper}" stroke-width="7"/>`:
      `<rect x="${i*14-4}" y="${i%3*9}" width="10" height="72" rx="5" fill="${paper}"/>`).join("");
    return `<svg viewBox="0 0 100 100" class="ls-print" aria-hidden="true"><rect width="100" height="100" fill="${ink}"/>
      <g transform="rotate(${seed%4*90} 50 50)">${pattern}</g>
      <rect x="8" y="62" width="84" height="30" fill="#103626"/><text x="13" y="82" fill="#fbf8df" font-family="monospace" font-size="12" letter-spacing="1">EG / ${String(seed%1000).padStart(3,"0")}</text></svg>`;
  }
  const shot = a => {
    const url = a?.cover;
    return /^(?:https?:\/\/|data:image\/(?:png|jpe?g|webp);base64,)/i.test(url||"")
      ? '<img src="'+esc(url)+'" alt="" loading="lazy" referrerpolicy="no-referrer">' : sleeve(a);
  };
  const storageKey = () => "eg.studio.v1."+(state.username||"guest");
  const monthKey = () => {
    const now=new Date();
    return now.getFullYear()+"-"+String(now.getMonth()+1).padStart(2,"0");
  };
  const blank = () => ({marks:{}, counts:{}, quiet:false});
  let owner, notes=blank(), session, mic, wake, requestingWake=false, cards=[], credits=[], albumCache=new Map();
  let picks=[],genre="", status="", suggestion="";
  function restore() {
    if(owner===storageKey())return;
    reset();
    owner=storageKey();
    try { notes={...blank(),...JSON.parse(localStorage.getItem(owner)||"{}")}; }
    catch { notes=blank(); }
    picks=[]; genre=""; status=""; session=null; albumCache.clear();
  }
  function save() {
    if(owner!==storageKey())return;
    try{ localStorage.setItem(owner,JSON.stringify(notes)); }
    catch { showToast("Out of local storage. This change lasts for this visit only."); }
  }
  function redraw(top=false){
    if(state.activeTab!=="listen" || !byId("ls"))return;
    const scroll=viewport().scrollTop;
    const folds=[...byId("ls").querySelectorAll("[data-fold]")].map(el=>[el.dataset.fold,el.open]);
    const target=document.activeElement?.dataset?.ls;
    const activeInput=document.activeElement?.id;
    const pos=document.activeElement?.selectionStart;
    const targetRoot=byId("ls");
    targetRoot.outerHTML=renderListening();
    bindListening();
    if(!top){
      for(const [id,open] of folds) {
        const el=byId("ls").querySelector('[data-fold="'+id+'"]');
        if(el)el.open=open;
      }
      const el=target?[...byId("ls").querySelectorAll("[data-ls]")].find(b=>b.dataset.ls===target):byId(activeInput);
      if(el && byId("ls").contains(el)){
        el.focus({preventScroll:true});
        if(pos!=null && el.setSelectionRange)el.setSelectionRange(pos,pos);
      }
    }
    viewport().scrollTop=top?0:scroll;
  }

  function start(a,track=""){
    const curated=window.egLibraryNotes?.(a) || {};
    const base=list(a.tracks).filter(t=>t?.title);
    const tracks=base.length?base:list(curated.tracks);
    const title=typeof track==="string"?track:track?.title;
    session={a,curated,tracks,heardOnly:!tracks.length,track:title||tracks[0]?.title||"",manual:!!title,
      data:null,artist:null,album:null,articles:new Map(),loading:false,requested:false,
      room:false,dim:false,pinned:false,wantsWake:false,played:false,person:null,position:0,
      cueDraft:null,note:"",suggestions:null};
    status="";suggestion="";
    if(!tracks.length&&title)session.tracks=[{title}];
  }
  function openListening(a,track=""){
    restore();
    if(a?.title){
      reset();
      start(a,track);
    }
    state.activeTab="listen";
    render();
    if(viewport())viewport().scrollTop=0;
  }
  function current(s) {
    return s.tracks[s.position] && songKey(s.tracks[s.position].title)===songKey(s.track)
      ? s.tracks[s.position]
      : s.tracks.find(t=>songKey(t.title)===songKey(s.track)) || (s.track?{title:s.track}:null);
  }
  function select(s,i){
    if(!s.tracks[i])return;
    s.track=s.tracks[i].title;s.position=i;s.manual=true;s.cueDraft=null;s.person=null;
    suggestion="";
    if(mic)mic.ignoreUntil=Date.now()+35000;
  }
  const confirmedRelease = a => a.pressingUnconfirmed?"":shelfIdentity(a).release||"";
  const cacheKey = a => identity(a)+"/"+confirmedRelease(a);
  async function load(query) {
    try {
      if(window.egResearch?.get)return (await window.egResearch.get(query))||{};
      const r=await fetch("/.netlify/functions/session?"+new URLSearchParams(query),{signal:AbortSignal.timeout(13000)});
      return r.ok ? await r.json() : {};
    }catch{return {};}
  }
  function fetchNotes(s){
    if(!s||(!window.egResearch?.get&&(!canCallCloudApi()||navigator.onLine===false)))return;
    const a=s.a, params={artist:a.artist,title:a.title};
    if(!s.requested){
      s.requested=s.loading=true;
      const cache=cacheKey(a);
      const request=albumCache.has(cache)?Promise.resolve(albumCache.get(cache)):load({...params,release:confirmedRelease(a),listed:list(a.tracks).length?"1":"0"});
      request.then(data=>{
        if(session!==s||owner!==storageKey())return;
        if(data.ok){
          albumCache.set(cache,data);
          if(albumCache.size>50)albumCache.delete(albumCache.keys().next().value);
        }
        s.loading=false; s.error=!data.ok; s.album=data.album; s.artist=data.bio;s.profile=data.profile;s.scene=data.scene;s.data=data.data;s.suggestions=null;
        if(s.data?.tracks?.length){
          s.tracks=s.data.tracks.filter(t=>t?.title);s.heardOnly=false;
          if(!s.manual || !s.track)s.track=s.tracks[0]?.title||"";
          s.position=Math.max(0,s.tracks.indexOf(current(s)));
        }
        redraw();
      });
    }
    const person=s.person?.name;
    const tr=current(s);
    if(!person&&!tr?.title)return;
    const query=person?{...params,person}:{...params,track:tr.title,artist:tr.artist||a.artist};
    const id=person?"p/"+key(person):"t/"+songKey(tr.title);
    if(s.articles.has(id))return;
    s.articles.set(id,"loading");
    load(query).then(data=>{
      if(session!==s||owner!==storageKey())return;
      s.articles.set(id,data.person||data.track||null);
      redraw();
    });
  }

  // Keep only month totals and latest month, not a diary or raw mic data.
  function recordSpin(s){
    if(s.played)return;
    const a=s.a, id=identity(a), month=monthKey(), old=notes.counts[id];
    const entry=old?.month===month?old:{title:a.title,artist:a.artist,month,count:0,back:!!old};
    entry.count++;
    notes.counts[id]=entry; s.played=true;
    save();
  }
  function monthly(){
    const played=Object.values(notes.counts).filter(e=>e.month===monthKey()).sort((a,b)=>b.count-a.count);
    if(!played.length)return "";
    return frame("This month’s sleeve",tag("Private · "+monthKey())+
      '<ol>'+played.slice(0,6).map(a=>'<li>'+esc(a.title+" · "+a.artist+" ×"+a.count)+'</li>').join("")+'</ol>'+
      '<label>A line for the sleeve<input maxlength="72" id="ls-line" value="'+esc(session?.note||"")+'"></label>'+
      button("export","Save square sleeve","ls-hot")+p("Only spins you confirmed on this device count. Save a picture to share it yourself."),"month");
  }
  function exportSleeve(){
    const played=Object.values(notes.counts).filter(e=>e.month===monthKey()).sort((a,b)=>b.count-a.count);
    const canvas=document.createElement("canvas");canvas.width=canvas.height=1200;
    const ctx=canvas.getContext("2d");ctx.fillStyle="#103626";ctx.fillRect(0,0,1200,1200);
    ctx.strokeStyle="#617056";
    for(let r=110;r<690;r+=10){ctx.beginPath();ctx.arc(1140,125,r,0,Math.PI*2);ctx.stroke();}
    ctx.fillStyle="#f57527";ctx.beginPath();ctx.arc(1140,125,128,0,Math.PI*2);ctx.fill();
    function line(txt,y,font,color="#faf6d3"){ctx.fillStyle=color;ctx.font=font;ctx.fillText(txt,65,y,1050);}
    line("ENDGROOVE   /   "+monthKey(),98,"32px DM");
    line("On repeat",230,"700 110px Space","#f57527");
    played.slice(0,6).forEach((a,i)=>{
      line(String(i+1).padStart(2,"0")+"    "+a.artist+"  ×"+a.count,324+i*110,"28px DM");
      line(a.title,378+i*110,"700 47px Space");
    });
    const back=played.find(e=>e.back);
    if(back)line("Back on rotation   /   "+back.title,1030,"30px DM","#f57527");
    line(byId("ls-line")?.value||"",1120,"700 38px Space");
    const a=document.createElement("a");a.href=canvas.toDataURL();a.download="endgroove-"+monthKey()+".png";a.click();
  }
  function card(a,reason){
    cards.push(a);
    return '<button class="ls-card" type="button" data-ls="pick-'+(cards.length-1)+'">'+shot(a)+'<span>'+tag(reason)+'<strong>'+esc(a.title)+'</strong>'+esc(a.artist)+'</span></button>';
  }
  function deal(){
    const eligible=shelf().filter(a=>!genre||a.genre===genre);
    const bag=[...new Map(eligible.map(a=>[identity(a),a])).values()];
    const chosen=[];
    function take(a,reason){
      if(!a)return;
      chosen.push({a,reason});
      bag.splice(bag.indexOf(a),1);
    }
    // Crate adds are prepended. Reserve a new arrival before choosing an older LP.
    const newest=bag[0];
    const older=bag.slice(1).sort((a,b)=>(notes.counts[identity(a)]?.month||"").localeCompare(notes.counts[identity(b)]?.month||""));
    const cold=older.filter(a=>notes.counts[identity(a)]?.month!==monthKey());
    take(cold[Math.floor(Math.random()*cold.length)],"Off rotation");
    take(newest,"Latest on shelf");
    take(bag[Math.floor(Math.random()*bag.length)],"Wild card");
    if(chosen.length<3)take(bag[0],"One more");
    picks=chosen.slice(0,3);
  }
  function entry(){
    if(!picks.length||picks.some(p=>!state.crateIds.includes(p.a.id)))deal();
    const genres=[...new Set(shelf().map(a=>a.genre).filter(Boolean))].sort();
    const saved=list(window.egListenLater?.());
    const samples=list(window.egLibraryAlbums?.());
    const examples=list(window.egExamples?.());
    return '<header class="ls-entry">'+tag("Endgroove   /   Listening room")+'<h1>What’s on<br>the turntable?</h1>'+button("sound","Identify a song ↗","ls-hot")+button("shelf","Pick from My Shelf")+'</header>'+
      (picks.length?'<div class="ls-tools"><h2>For tonight</h2>'+button("deal","Shuffle")+
        '<select id="ls-genre" aria-label="Filter tonight by genre"><option value="">Any genre</option>'+genres.map(g=>'<option '+(g===genre?'selected':'')+'>'+esc(g)+'</option>').join("")+'</select></div><div class="ls-grid">'+picks.map(x=>card(x.a,x.reason)).join("")+'</div>':"")+
      (saved.length?'<h2>Listen later</h2><div class="ls-grid">'+saved.map(a=>card(a,a.by||a.username||"Saved")).join("")+'</div>':"")+
      (window.egSongs?.html?.()||"")+
      (examples.length?'<h2>Music in its time</h2><div class="ls-grid">'+examples.map(a=>card(a,"History")).join("")+'</div>':"")+
      (samples.length?'<h2>Studio stories</h2><div class="ls-grid">'+samples.map(a=>card(a,"Editor’s pick")).join("")+'</div>':"")+monthly();
  }
  function personAlbums(person,s){
    const friends=list(state.sharedFeed).filter(post=>state.following.includes(post.username)).map(post=>ALBUMS[post.albumId] || post).filter(Boolean);
    return [...shelf(),...friends].filter(a=>identity(a)!==identity(s.a)).flatMap(a=>{
      const people=[...list(albumCache.get(cacheKey(a))?.data?.people),...list(a.personnel)];
      const found=people.find(p=>p.id&&person.id?p.id===person.id:key(p.name)===key(person.name));
      return found?[{a,p:found,exact:!!(found.id&&person.id)}]:[];
    });
  }
  function next(s){
    if(!s.suggestions){
      const owned=shelf().filter(a=>identity(a)!==identity(s.a));
      const person=list(s.data?.people||s.a.personnel).slice(0,24).find(p=>personAlbums(p,s).some(v=>state.crateIds.includes(v.a.id)));
      const linked=person && personAlbums(person,s).find(v=>state.crateIds.includes(v.a.id));
      const genreMatch=owned.find(a=>a.genre && a.genre===s.a.genre);
      const friend=list(window.egListenLater?.()).find(a=>identity(a)!==identity(s.a)) ||
        list(state.sharedFeed).find(p=>state.following.includes(p.username)&&identity(p)!==identity(s.a));
      const discovery=list(s.a.similarAlbums)[0]||list(window.egLibraryAlbums?.()).find(a=>identity(a)!==identity(s.a)&&!own(a));
      s.suggestions=[
        {a:linked?.a||genreMatch||owned[0],why:linked?(linked.exact?"Also with ":"Possible credit · ")+person.name:genreMatch?"Also filed under "+genreMatch.genre:"From your shelf"},
        {a:friend,why:friend?.username?"Shared by @"+friend.username:"From Listen later"},
        {a:discovery,why:discovery?.reason||"Another studio story"}
      ];
    }
    const used=new Set([identity(s.a)]);
    return s.suggestions.map(({a,why})=>{
      if(!a || used.has(identity(a)))return "";
      used.add(identity(a));
      return card(a,why);
    }).join("");
  }
  function wiki(w){
    if(!w || w==="loading")return "";
    return p(w.intro)+list(w.highlights).map(h=>frame(h.topic,p(h.text),"w"+key(h.topic))).join("")+
      '<small>'+sourceLink(w.url,w.title+" · Wikipedia contributors")+' · '+sourceLink("https://creativecommons.org/licenses/by-sa/4.0/","CC BY-SA 4.0")+'</small>';
  }
  function cueFor(t,index){
    const instrument=list(t?.people).find(c=>/\b(guitar|bass|piano|saxophone|trumpet|violin|cello|drums|organ|flute|synthesizer|harmonica)\b/i.test(c.role));
    if(instrument)return "Follow "+instrument.name+"’s part ("+instrument.role+"). How does it change as the arrangement fills out?";
    const cues=[
      "Which sound first establishes the pulse? Try to hold onto it as the arrangement grows.",
      "Follow the lowest notes. Where do they move with the melody, and where do they pull away?",
      "Close your eyes. Which sound feels closest, and which feels farthest away?",
      "Listen for a recurring phrase. Does it land the same way when it comes back?",
      "Notice the space between phrases. Who fills it, and who leaves it open?",
      "Focus on the ending. Where does the energy start to change?",
      "Try following the part you usually ignore. When does it take the lead?",
      "Compare the opening texture to the previous track. How does the change set the mood?",
      "Count the pulse through the quietest section. What keeps it moving?",
      "Pick out the loudest moment. Is it a change in volume or more parts playing at once?"
    ];
    return cues[Math.max(0,index)%cues.length];
  }
  function artistStory(s){
    const profile=s.profile;
    const text=p(s.curated.artist)+wiki(s.artist);
    if(!profile)return text;
    return text+p(profile.intro)+[["Members",profile.members],["Also in",profile.groups],["Aliases",profile.aliases]]
      .map(([name,people])=>people?.length?p(name+" · "+people.join(", ")):"").join("")+sourceLink(profile.url,"Discogs artist profile");
  }

  function timeline(s){
    const items=list(s.curated.timeline).length?s.curated.timeline:list(s.album?.timeline);
    const events=items.map(item=>'<li>'+tag(item.date)+p(item.event)+'</li>').join("");
    return (events?'<ol>'+events+'</ol>':"")+
      (s.data?.date?p("This edition · "+s.data.date):"")+
      list(s.data?.rooms).map(r=>p(r.role+" · "+r.name)).join("");
  }
  function creditRows(rows){
    return rows.map(person=>{
      credits.push(person);
      return '<button class="ls-person" data-ls="credit-'+(credits.length-1)+'"><strong>'+esc(person.name)+'</strong><span>'+esc([person.role,person.scope].filter(Boolean).join(" · "))+'</span></button>';
    }).join("");
  }
  function explore(s) {
    if(!s.person)return "";
    const person=s.person, others=personAlbums(person,s), bio=s.articles.get("p/"+key(person.name));
    return '<aside class="ls-cue" id="ls-person">'+button("close","Close")+'<h2>'+esc(person.name)+'</h2>'+p(person.role)+
      (person.id?sourceLink("https://www.discogs.com/artist/"+Number(person.id),"Discogs credits"):"")+
      (bio==="loading"?p("Looking up the musician…"):wiki(bio))+
      (others.length?'<h3>On other records</h3><div class="ls-grid">'+others.slice(0,12).map(x=>card(x.a,(x.exact?"":"Check name · ")+x.p.role)).join("")+'</div>':p("No other matches in the shelf and shared credits loaded here."))+
      button("flag","Flag a mistaken credit")+'</aside>';
  }
  function markKey(s){return identity(s.a)+"/"+songKey(s.track);}
  function reception(s,song) {
    const rows=[],seen=new Set();
    for(const r of [...list(window.egCritics?.(s.a)),...list(s.album?.scores)]){
      if(!r?.critic||r.score==null||String(r.score).trim()==="")continue;
      const source=sourceLink(r.url,r.critic)||sourceLink(s.album?.url,r.critic+" · via Wikipedia");
      if(!source)continue;
      // A byline and a publication can point to two copies of the same
      // review. Keep other reviews from that publication, even at the same grade.
      const names=[r.critic,r.critic.split(" · ")[0]].map(name=>key(name)+"/"+r.score);
      const links=[r.url,...list(r.alsoAt)].filter(Boolean).map(url=>"link/"+url.replace(/^https?:/i,"")+"/"+r.score);
      if(links.some(id=>seen.has(id))||(!r.url&&seen.has(names[0])))continue;
      for(const id of [...names,...links])seen.add(id);
      rows.push('<li>'+source+'<strong>'+esc(r.score)+'</strong></li>');
    }
    const quotes=[],used=new Set();
    for(const w of [s.album,song]){
      for(const note of list(w?.reception)){
        if(!note.text||used.has(note.text)||!w.url)continue;
        used.add(note.text);
        quotes.push(tag(note.topic)+p(note.text)+sourceLink(w.url,w.title+" · Wikipedia contributors"));
      }
    }
    if(!rows.length&&!quotes.length)return "";
    return '<section class="ls-reviews"><h2>Reviews & reactions</h2>'+
      (rows.length?tag("Published album scores")+'<ul>'+rows.join("")+'</ul>':"")+
      (s.album?.scores?.length?sourceLink(s.album.url,"Ratings table · Wikipedia contributors"):"")+
      quotes.slice(0,1).join("")+frame("More on the release",quotes.slice(1).join(""),"reviews")+
      (used.size||s.album?.scores?.length?sourceLink("https://creativecommons.org/licenses/by-sa/4.0/","Wikipedia · CC BY-SA 4.0"):"")+'</section>';
  }
  function archiveLinks(s,song){
    const seen=new Set(), groups=[];
    for(const w of [song,s.album,s.artist]){
      const items=[];
      for(const ref of list(w?.citations)){
        if(!ref?.title || !ref.url || seen.has(ref.url))continue;
        const link=sourceLink(ref.url,ref.title);
        if(!link)continue;
        seen.add(ref.url);
        items.push('<li>'+tag([ref.kind,ref.publisher,ref.date].filter(Boolean).join(" · "))+link+'</li>');
      }
      if(!items.length)continue;
      groups.push('<h3>'+esc(w.title)+'</h3><ul>'+items.join("")+'</ul>'+sourceLink(w.url,"Listed by Wikipedia contributors"));
    }
    if(!groups.length)return "";
    return '<section class="ls-press"><h2>Interviews &amp; press</h2>'+
      p("Open the original coverage cited in the articles. Some publications require a subscription.")+
      groups[0]+frame("More reading",groups.slice(1).join(""),"press")+
      sourceLink("https://creativecommons.org/licenses/by-sa/4.0/","Bibliographies · CC BY-SA 4.0")+'</section>';
  }
  function world(s,song){
    const d=window.egHistory?.(s.a,s.track)||window.egHistory?.(s.a)||{};
    const articles=[song,s.album,s.artist].filter(x=>x?.url);
    const used=new Set();
    const sections=[["The scene",d.scene],["Historical context",d.history],["Voices",d.voices]]
      .filter(pair=>pair[1]).map(([label,text])=>tag(label)+p(text)).join("");
    const more=articles.flatMap(w=>list(w.context).map(block=>{
      if(!block.text||used.has(block.text))return "";
      used.add(block.text);
      return '<div>'+tag(block.topic)+p(block.text)+sourceLink(w.url,w.title+" · Wikipedia contributors")+'</div>';
    })).filter(Boolean);
    const refs=list(d.sources).map(r=>sourceLink(r.url,r.title)).join("");
    const scene=s.scene?.text&&s.scene?.url?tag("Genre history · "+s.scene.title)+p(s.scene.text)+sourceLink(s.scene.url,s.scene.title+" · Wikipedia contributors"):"";
    if(!sections&&!more.length&&!scene)return "";
    return '<section class="ls-world"><h2>The world around the record</h2>'+sections+
      (refs?'<div class="ls-sources">'+refs+'</div>':"")+
      (sections?"":more.shift()||"")+scene+frame("More from the archives",more.join(""),"context")+
      (used.size||scene?sourceLink("https://creativecommons.org/licenses/by-sa/4.0/","Wikipedia passages · CC BY-SA 4.0"):"")+'</section>';
  }
  function room(s){
    const a=s.a, t=current(s), i=s.tracks.indexOf(t), d=s.curated;
    const piece=list(d.tracks).find(row=>songKey(row.title)===songKey(t?.title));
    const song=s.articles.get("t/"+songKey(t?.title));
    const artist=artistStory(s);
    const highlights=list(s.album?.highlights);
    // If the session itself is sparsely documented, lead with the band.
    // Imported placeholders and model-generated paragraphs are not evidence.
    const history=d.story||highlights[0]?.text;
    const useArtist=!history&&!!artist;
    const lede=history||d.artist||s.artist?.intro||s.profile?.intro||s.album?.intro;
    const albumCredits=list(s.data?.people);
    const people=list(t?.people);
    const intro=lede || (s.loading?"Checking the recording and artist archives…":"No sourced recording story yet. Explore the artist below.");
    const me=notes.marks[markKey(s)];
    const nextTrack=s.tracks[i+1];
    const flip=t?.side&&nextTrack?.side&&t.side[0]!==nextTrack.side[0]&&/[A-Za-z]/.test(nextTrack.side[0]);
    const cue=piece?.cue||((history||people.length||song?.intro)?cueFor(t,i):"");
    const artwork=(!a.cover||a.cover===VINYL_FALLBACK_SVG)&&s.data?.cover?s.data:a;
    const fullArtist=artist || sourceLink("https://www.discogs.com/search/?type=artist&q="+encodeURIComponent(a.artist),"Find "+a.artist+" on Discogs");
    const info=wiki(s.album);
    const cited=list(d.sources).map(ref=>sourceLink(ref.url,ref.title)).join(" ");
    const evidence=cited+sourceLink(s.data?.releaseUrl,s.data?.digital?"Apple Music · digital track order":"Discogs · release credits")+
      (s.album?.url?sourceLink(s.album.url,"Album · Wikipedia contributors"):"")+
      sourceLink(s.artist?.url,"Artist · Wikipedia contributors")+sourceLink(s.profile?.url,"Artist · Discogs")+
      (s.artist||s.album?sourceLink("https://creativecommons.org/licenses/by-sa/4.0/","Extracts · CC BY-SA 4.0"):"");
    const summary='<div class="ls-status" id="ls-status" role="status">'+esc(status)+'</div>'+
      (suggestion?button("accept","Switch to "+suggestion,"ls-hot"):"");
    const listLabel=s.heardOnly?(t?"Selected song":"Album"):t&&i<0?"Outside this listing":s.data?.digital?"Digital listing":s.data?.releaseUrl?"Release listing":"Track list";
    const tools='<div class="ls-tools">'+button("home","← Listen")+
      button("follow",mic?"■ Stop mic":"Follow record",mic?"ls-hot":"")+
      button("room",s.room?"Read along":"Room view")+
      (s.room?button("dim",s.dim?"Brighten":"Dim")+button("awake",s.wantsWake?"Let screen sleep":"Stay awake"):
        button("record","Record ↗"))+'</div>';
    const control='<div class="ls-nav">'+button("prev","←","","aria-label=\"Previous song\" "+(i<=0?"disabled":""))+
      '<select id="ls-track" aria-label="Track and side" '+(!s.tracks.length?"disabled":"")+'>'+
      (i<0?'<option value="-1">'+esc(t?.title||"Select a track")+'</option>':"")+
      s.tracks.map((row,j)=>'<option value="'+j+'" '+(j===i?"selected":"")+'>'+esc(trackLabel(row))+'</option>').join("")+'</select>'+
      button("next",flip?"Flip →":"→","","aria-label=\"Next song\" "+(!nextTrack?"disabled":""))+'</div>';
    const head=tools+summary+'<div class="ls-hero"><div class="ls-art">'+shot(artwork)+'</div><div>'+
      tag([a.artist,a.title].join("   /   "))+'<h1>'+esc(t?.title||a.title)+'</h1>'+tag([listLabel,t?.side,t?.length].filter(Boolean).join(" · "))+control+
      (s.room?p((piece?.story||intro).split(/(?<=[.!?])\s/)[0]):'<div class="ls-tools">'+button("play",s.played?"Spin counted ✓":"I’m spinning this",s.played?"":"ls-hot",s.played?"disabled":"")+
        button("pin",s.pinned?"Unpin":"Pin reading","",'aria-pressed="'+s.pinned+'"')+(t&&window.egSongs?.toggle?button("save-song",window.egSongs?.has(a,t.title)?"Song saved ✓":"Save song"):"")+(t&&window.egShareTrack?button("share","Send song"):"")+'</div>')+
      '</div></div>';
    if(s.room)return head;
    const story='<div class="ls-story">'+tag(useArtist?"Artist profile":"In the studio")+
      '<h2>'+esc(useArtist?a.artist:a.title)+'</h2>'+p(intro)+
      (!history&&artist?frame("More about "+a.artist,fullArtist,"artist"):frame("The artist · "+a.artist,fullArtist,"artist"))+
      frame("Album history",info,"album")+frame("Dates & studios",timeline(s),"timeline")+'</div>';
    const track= t?'<section>'+tag("The song   /   "+(t.side||t.title))+
      '<h2>'+esc(t.title)+'</h2>'+p(piece?.story)+
      (song==="loading"?tag("Checking song credits…"):wiki(song))+
      (!piece?.story&&!song?.intro&&!people.length&&!s.loading&&song!=="loading"?(s.artist?.highlights?.[0]?tag("About "+a.artist)+p(s.artist.highlights[0].text)+sourceLink(s.artist.url,"Wikipedia contributors"):p("No song-specific sources yet.")):"")+
      (people.length?'<h3>Credited here</h3>'+creditRows(people.slice(0,3))+frame("All song credits",creditRows(people.slice(3)),"song-people"):"")+
      (cue||me?'<aside class="ls-cue">'+tag("Listening prompt")+
        (notes.quiet?"":p(cue))+button("mute",notes.quiet?"Show prompts":"Hide prompts")+
        button("mark",me?.star?"Marked ✓":"Mark moment")+'</aside>':"")+
      (window.egRefine?.ask(a,t)||"")+
      frame("My listening note",'<label>Private on this device<textarea maxlength="500" id="ls-cue">'+esc(s.cueDraft??me?.cue??"")+'</textarea></label>'+button("save","Save note","ls-hot"),"cue")+'</section>':"";
    const albumPeople=albumCredits.length?albumCredits:list(a.personnel).filter(x=>x.name!==a.artist);
    const other=next(s);
    return head+(window.egCuts?.banner?.(a,s.track)||"")+explore(s)+'<div class="ls-columns">'+story+track+'</div>'+world(s,song)+reception(s,song)+archiveLinks(s,song)+
      (albumPeople.length?'<h2>'+(albumCredits.length?"Release credits":"Record notes · unverified credits")+'</h2>'+
        '<small>Only credits tied to a specific track are shown above.</small>'+creditRows(albumPeople.slice(0,3))+frame("More credits",creditRows(albumPeople.slice(3)),"all-people"):"")+
      '<div class="ls-sources">'+evidence+button("flag","Suggest a correction")+
      (s.error?button("retry","Retry archives"):"")+'</div>'+
      (other?'<h2>Spin next</h2><div class="ls-grid">'+other+'</div>':"")+monthly();
  }
  function renderListening(){
    restore(); cards=[];credits=[];
    return '<div class="sa-view ls '+(session?.room?"ls-room ":"")+(session?.dim&&session?.room?"ls-dim":"")+'" id="ls">'+(session?room(session):entry())+'</div>';
  }

  function say(text){status=text;if(byId("ls-status"))byId("ls-status").textContent=text;}
  function releaseWake(){wake?.release().catch(()=>{});wake=null;}
  async function lock(s){
    if(wake||requestingWake||!s?.wantsWake||document.hidden)return;
    requestingWake=true;
    try{
      const handle=await navigator.wakeLock.request("screen");
      if(session!==s||state.activeTab!=="listen"||!s.wantsWake)handle.release().catch(()=>{});
      else {wake=handle; handle.addEventListener("release",()=>{if(wake===handle)wake=null;});}
    }catch{s.wantsWake=false;say("This device can’t keep the screen on right now.");}
    finally{requestingWake=false;}
  }
  function stop(){
    const m=mic;mic=null;
    if(!m)return;
    clearTimeout(m.timer);m.controller?.abort();
    if(m.rec?.state==="recording")try{m.rec.stop();}catch{}
    m.stream?.getTracks().forEach(track=>track.stop());
    m.ctx?.close()?.catch(()=>{});
  }
  function reset(){
    stop();releaseWake();
    if(session)session.wantsWake=false;
    suggestion="";status="";
  }
  function matched(s,album,title){
    const track=s.tracks.find(t=>songKey(t.title)===songKey(title));
    const verified=track&&[track.artist,s.a.artist].filter(Boolean).some(name=>key(name)===key(album?.artist));
    if(!verified)return "";
    return track.title;
  }
  function followMatch(s,m,data) {
    // Without a printed listing, a fingerprint that also names this album
    // can extend our session list. Never persist these guesses as release metadata.
    if(s.heardOnly && data.recognitionSource==="audd" && identity(data.album)===identity(s.a) &&
       typeof data.recognizedTrack==="string" && data.recognizedTrack.trim() &&
       !s.tracks.some(t=>songKey(t.title)===songKey(data.recognizedTrack))) {
      s.tracks.push({title:data.recognizedTrack.trim().slice(0,300)});
    }
    const title=matched(s,data.album,data.recognizedTrack);
    if(!title){say("Mic on · Match uncertain. Keeping your place.");return;}
    if(title===s.track){
      suggestion="";say("Mic on · "+title);
      if(byId("ls")?.querySelector('[data-ls="accept"]'))redraw();
      return;
    }
    if(s.pinned||Date.now()<m.ignoreUntil||byId("ls")?.querySelector("textarea:focus,input:focus")||s.person){
      suggestion=title;say("Mic on · Heard "+title+". Your place is held.");
    }else{
      s.track=title;s.manual=true;s.position=s.tracks.indexOf(current(s));s.cueDraft=null;
      suggestion="";say("Mic on · "+title);
    }
    redraw();
  }
  async function sample(m,s) {
    if(mic!==m)return;
    const later=ms=>{ if(mic===m)m.timer=setTimeout(()=>sample(m,s),ms); };
    if(m.analyser&&m.ctx?.state==="running"){
      const values=new Uint8Array(m.analyser.fftSize);
      m.analyser.getByteTimeDomainData(values);
      const rms=Math.sqrt(values.reduce((n,v)=>n+(v-128)**2,0)/values.length);
      if(rms<1.5){
        say("Mic on · Quiet room. Waiting for the music or a side flip.");
        later(3500);return;
      }
    }
    try{
      const parts=[];
      m.rec=new MediaRecorder(m.stream);
      m.rec.ondataavailable=e=>{if(mic===m&&e.data.size)parts.push(e.data);};
      const done=new Promise((resolve,reject)=>{m.rec.onstop=resolve;m.rec.onerror=reject;});
      m.rec.start();
      say("Mic on · Checking the song…");
      m.timer=setTimeout(()=>{if(mic===m&&m.rec.state==="recording")m.rec.stop();},8500);
      await done;
      if(mic!==m)return;
      const type=(m.rec.mimeType||"audio/webm").split(";")[0];
      const dataUrl=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);reader.onerror=reject;
        reader.readAsDataURL(new Blob(parts,{type}));
      });
      if(mic!==m)return;
      m.controller=new AbortController();
      m.timer=setTimeout(()=>m.controller.abort(),24000);
      const r=await fetch("/.netlify/functions/identify",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action:"sound",audioBase64:dataUrl.split(",")[1],mimeType:type,language:getEffectiveLanguage()}),signal:m.controller.signal});
      if(mic!==m)return;
      clearTimeout(m.timer);
      const data=await r.json();
      if(mic!==m)return;
      if(!r.ok && r.status!==422){
        stop();say("Mic stopped. Recognition unavailable. Choose a track manually.");redraw();return;
      }
      followMatch(s,m,data);later(22000);
    }catch{
      if(mic===m){stop();say("Mic stopped. Check your connection or choose a track.");redraw();}
    }
  }
  async function follow(s) {
    if(!canCallCloudApi()||!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){
      say("Mic matching isn’t available here. Choose songs with the arrows.");return;
    }
    if(!confirm("Follow this record? While this screen is open the microphone stays on. Endgroove sends short room audio clips about every 30–45 seconds to its cloud recognition service (AudD or Google Gemini). Nearby conversations may be captured. Endgroove doesn’t save clips. Provider data policies apply. Tap Stop mic at any time."))return;
    const m=mic={ignoreUntil:0};say("Requesting microphone…");redraw();
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(mic!==m||document.hidden||state.activeTab!=="listen"){stream.getTracks().forEach(t=>t.stop());return;}
      m.stream=stream;
      stream.getTracks().forEach(t=>t.onended=()=>{
        if(mic===m){stop();say("Microphone disconnected.");redraw();}
      });
      try{
        const ctx=m.ctx=new (window.AudioContext||window.webkitAudioContext)();
        const analyser=ctx.createAnalyser();
        ctx.createMediaStreamSource(stream).connect(analyser);
        if(ctx.state==="running")m.analyser=analyser;
      }catch{}
      say("Mic on · Waiting for the music…");m.timer=setTimeout(()=>sample(m,s),800);
    }catch{
      if(mic===m){stop();say("Microphone unavailable. Choose a track manually.");redraw();}
    }
  }
  function prepare(a){
    if(a.id&&ALBUMS[a.id]&&identity(ALBUMS[a.id])===identity(a))return ALBUMS[a.id];
    const id="listening-"+Date.now();
    const temp=albumFromSearchHit({id,artist:a.artist,title:a.title,cover:a.cover,year:a.year,
      label:a.label,releaseId:shelfIdentity(a).release});
    temp.id=id;temp.tracks=list(a.tracks).filter(t=>t?.title);temp.pressingUnconfirmed=true;
    ALBUMS[id]=temp;
    return temp;
  }
  function handle(command){
    const s=session;
    const index=Number(command.split("-")[1]);
    if(command.startsWith("pick-")){
      const picked=cards[index];
      const target=picked.trackTitle||picked.track?.title||(typeof picked.track==="string"?picked.track:"")||picked.songTitle||"";
      openListening(own(picked)||prepare(picked),target);return;
    }
    if(command.startsWith("credit-")){
      s.person=credits[index];redraw();
      byId("ls-person")?.scrollIntoView({block:"nearest"});return;
    }
    switch(command){
      case "home":reset();session=null;picks=[];redraw(true);return;
      case "sound":state.activeTab="scan";state.scanMode="sound";render();return;
      case "shelf":state.activeTab="crate";shopping().wantedTab=false;render();return;
      case "deal":deal();break;
      case "close":s.person=null;break;
      case "prev":case "next":select(s,s.tracks.indexOf(current(s))+(command==="prev"?-1:1));break;
      case "follow":if(!mic){follow(s);return;} stop();say("Mic off");suggestion="";break;
      case "accept":select(s,s.tracks.findIndex(t=>t.title===suggestion));s.pinned=false;break;
      case "pin":s.pinned=!s.pinned;break;
      case "record":{
        const a=prepare(s.a);
        if(s.data?.tracks?.length&&!list(a.tracks).length&&!state.crateIds.includes(a.id))a.tracks=s.data.tracks;
        reset();shopping().details=true;openAlbumStory(a.id);return;
      }
      case "save-song":window.egSongs.toggle(s.a,s.track);redraw();return;
      case "share":window.egShareTrack?.(prepare(s.a),s.track);return;
      case "room":s.room=!s.room;if(!s.room){s.wantsWake=false;releaseWake();}redraw(true);return;
      case "dim":s.dim=!s.dim;break;
      case "awake":s.wantsWake=!s.wantsWake;if(s.wantsWake)lock(s);else releaseWake();break;
      case "play":recordSpin(s);break;
      case "mark":case "save":{
        const m=notes.marks[markKey(s)] ||= {};
        if(command==="mark")m.star=!m.star;
        else{m.cue=s.cueDraft??m.cue??"";showToast("Saved on this device");}
        save();break;
      }
      case "mute":notes.quiet=!notes.quiet;save();break;
      case "flag":
        if(!state.feedbackTitleDraft&&!state.feedbackDetailsDraft){
          state.feedbackTitleDraft="Session correction · "+s.a.title;
          state.feedbackDetailsDraft=[s.a.artist,s.a.title,s.track,s.person?.name].filter(Boolean).join(" / ")+"\n";
        }
        Object.assign(state,{showFeedbackModal:true,feedbackType:"suggestion",feedbackIncludeDiagnostics:false,feedbackSubmitError:"",feedbackSubmitResult:null});
        render();return;
      case "retry":s.requested=false;s.error=false;s.articles.clear();albumCache.delete(cacheKey(s.a));break;
      case "export":exportSleeve();return;
    }
    redraw();
  }
  function bindListening(){
    if(state.activeTab!=="listen"||!byId("ls")){
      if(mic){stop();status="Mic stopped when you left Listen.";}
      releaseWake();if(session)session.wantsWake=false;
      return;
    }
    const root=byId("ls");
    root.onclick=e=>{
      const b=e.target.closest("button[data-ls]");
      if(b&&!b.disabled)handle(b.dataset.ls);
    };
    root.onchange=e=>{
      if(e.target.id==="ls-track"){select(session,Number(e.target.value));redraw();}
      if(e.target.id==="ls-genre"){genre=e.target.value;deal();redraw();}
    };
    root.oninput=e=>{
      if(e.target.id==="ls-cue")session.cueDraft=e.target.value;
      if(e.target.id==="ls-line"&&session)session.note=e.target.value;
    };
    fetchNotes(session);
  }
  function stopInBackground(){
    const wasOn=!!mic;
    stop();releaseWake();
    if(wasOn){status="Mic stopped while Listen was in the background.";redraw();}
  }
  document.addEventListener("visibilitychange",()=>{
    if(document.hidden)stopInBackground();
    else if(state.activeTab==="listen")lock(session);
  });
  window.addEventListener("pagehide",stopInBackground);
  Object.assign(window,{openListening,renderListening,bindListening});
})();
