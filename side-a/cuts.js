// Friends and song bookmarks stay distinct from ownership.
(() => {
  const esc=v=>escapeHtml(String(v??""));
  const storage=kind=>"eg."+kind+".v1/"+shelfStorageKey(state.username);
  const read=kind=>{
    try {
      const arr=JSON.parse(localStorage.getItem(storage(kind)));
      return Array.isArray(arr)?arr.filter(x=>x&&typeof x.artist==="string"&&typeof x.title==="string"):[];
    }catch{return [];}
  };
  const same=(a,b)=>normalizeArtistTitleKey(a.artist,a.title)===normalizeArtistTitleKey(b.artist,b.title);
  const bySong=(a,t)=>x=>same(x,a)&&x.track===t;
  const list=()=>read("songs");
  const has=(a,t)=>list().some(bySong(a,t));
  function write(kind,rows){
    try{localStorage.setItem(storage(kind),JSON.stringify(rows));return true;}
    catch{showToast("Couldn’t save on this device. Check available storage.");return false;}
  }
  function toggle(a,track){
    if(!a?.title||!track)return;
    const saved=list(),added=!saved.some(bySong(a,track));
    if(!write("songs",added?[{...shopItem(a),track},...saved]:saved.filter(x=>!bySong(a,track)(x))))return;
    showToast(added?"Saved to Listen · Songs":"Removed from saved songs");
    if(added)window.egResearch?.enqueue(a,track);
  }
  const later=()=>read("later");
  const songHtml=()=>{
    const rows=list();
    return rows.length?`<section class="eg-songs"><h2>Saved songs</h2>${rows.map((x,i)=>`<div>
      <button type="button" data-eg-song="${i}"><b>${esc(x.track)}</b><small>${esc(x.artist)} · ${esc(x.title)}</small></button>
      <button type="button" data-eg-unsave="${i}" aria-label="Remove ${esc(x.track)} from saved songs">×</button></div>`).join("")}</section>`:"";
  };
  Object.assign(window,{egSongs:{list,has,toggle,html:songHtml},egListenLater:later});
  let filter="all", note, account;
  function compare(viewing,ids){
    const match=buildShelfLookup();
    const general=new Set(),masters=new Set();
    for(const w of shopping().wants.values()){
      const keys=shelfIdentity(w);
      if(keys.name)general.add(keys.name);
      if(keys.master)masters.add(keys.master);
    }
    const bins={all:new Set(ids),shared:new Set(),different:new Set(),wanted:new Set(),new:new Set()};
    for(const id of ids){
      const a=ALBUMS[id],mine=match(a),keys=shelfIdentity(a);
      if(mine)bins.shared.add(id);else bins.new.add(id);
      if(mine?.kind==="different")bins.different.add(id);
      if(general.has(keys.name)||masters.has(keys.master))bins.wanted.add(id);
    }
    const names={all:"All",shared:"In common",different:"Different pressings",wanted:"Albums I want",new:"New to me"};
    const buttons=Object.keys(names).map(k=>`<button type="button" aria-pressed="${filter===k}" data-eg-compare="${k}">${names[k]} <b>${bins[k].size}</b></button>`);
    return {keep:a=>bins[filter].has(a.id),html:ids.length?`<section class="eg-compare-friends">
      <strong>Compare our shelves</strong><div>${buttons.join("")}</div>
      <small>Counts are for their full shelf. Your wants are visible only to you.</small></section>`:""};
  }
  function laterButton(a,by){
    if(!a?.id)return "";
    const saved=later().some(row=>same(a,row));
    return `<button type="button" data-eg-later="${esc(a.id)}" data-by="${esc(by)}" class="eg-later" aria-pressed="${saved}">${saved?"Saved ✓":"Listen later"}</button>`;
  }
  function listenLater(a,by){
    const old=later(),saved=old.some(row=>same(a,row));
    if(!write("later",saved?old.filter(row=>!same(row,a)):[{...shopItem(a),by},...old]))return;
    render();
    showToast(saved?"Removed from Listen later":"Saved in Listen later");
  }
  // Only include the public title, performer, track and intentionally shared text.
  // A URL fragment doesn't send the note to our servers.
  function link(a,track,message){
    const base=new URL(location.href);
    base.search="";base.hash="play="+encodeURIComponent(JSON.stringify([a.artist,a.title,track,message]));
    return base.href;
  }
  window.egShareTrack=async(a,t,message)=>{
    if(!a)return;
    const note=prompt("Anyone with the link can read this note. What should they listen for?",message||"");
    if(note===null)return;
    const url=link(a,t||"",note.slice(0,360));
    const title=(t||a.title)+" · "+a.artist;
    if(navigator.share){
      try{await navigator.share({title,text:title,url});return;}catch(e){if(e.name==="AbortError")return;}
    }
    if(!await copyText(url,"Link copied. Send it with your note."))prompt("Copy your link",url);
  };
  function fromLink(){
    if(!location.hash.startsWith("#play="))return false;
    try{
      const data=JSON.parse(decodeURIComponent(location.hash.slice(6)));
      if(!Array.isArray(data)||data.length!==4||data.some(x=>typeof x!=="string"||x.length>400))throw Error();
      const [artist,title,track,message]=data;
      if(!artist||!title||/[<>]/.test(artist+title+track))throw Error();
      const item={artist,title,track};
      note={...item,message};
      openItem(item);
      return true;
    }catch{showToast("Couldn’t read that song link");return false;}
  }
  function openItem(x){
    if(!x)return;
    const existing=state.crateIds.map(id=>ALBUMS[id]).find(a=>a&&same(x,a)&&(!x.releaseId||shelfIdentity(a).release===x.releaseId));
    const a=existing || {...albumFromSearchHit({artist:x.artist,title:x.title,releaseId:x.releaseId,cover:x.cover}),pressingUnconfirmed:true};
    if(!existing){
      a.id="song-"+Date.now();
      a.tracks=window.egLibraryNotes?.(a)?.tracks?.map(({title})=>({title})) || [];
      ALBUMS[a.id]=a;
    }
    window.openListening(a,x.track);
  }
  function banner(a,t){
    if(!note||!same(a,note)||note.track&&note.track!==t)return "";
    return `<aside class="ls-cue"><strong>Sent with this record</strong><p>${esc(note.message||"Listen to this one.")}</p>
      <button type="button" data-eg-reply>Send a reply ↗</button></aside>`;
  }
  function afterRender(){
    if(account!==state.username){
      filter="all";account=state.username;window.egResearch?.scan();
    }
  }
  function start(){
    const viewport=document.getElementById("app-viewport");
    viewport.addEventListener("click",e=>{
      const b=e.target.closest?.("button");
      if(!b)return;
      const d=b.dataset,a=ALBUMS[state.selectedAlbumId];
      if(d.egListen!=null&&a)window.openListening(a);
      if(d.egTrack!=null&&a)window.openListening(a,a.tracks[Number(d.egTrack)]?.title||"");
      if(d.egSave!=null&&a){
        const track=a.tracks[Number(d.egSave)]?.title;
        toggle(a,track);
        const on=has(a,track);
        b.setAttribute("aria-pressed",String(on));b.textContent=on?"✓":"+";
      }
      if(d.egSong!=null)openItem(list()[Number(d.egSong)]);
      if(d.egUnsave!=null){
        const x=list()[Number(d.egUnsave)];
        if(x){toggle(x,x.track);render();}
      }
      if(d.egLater&&ALBUMS[d.egLater])listenLater(ALBUMS[d.egLater],d.by);
      if(d.egQuestion&&a){
        const release=!a.pressingUnconfirmed&&shelfIdentity(a).release;
        window.egShareTrack(a,"","@"+d.egQuestion+" how does this pressing"+(release?" (Discogs "+release+")":"")+" sound on your system?");
      }
      if(d.egReply!=null&&note)window.egShareTrack(note,note.track);
      if(d.egCompare){
        const y=b.closest(".eg-compare-friends").getBoundingClientRect().top;
        filter=d.egCompare;state.friendShelfQuery="";state.friendShelfCrateIndex=0;
        render();
        const block=document.querySelector(".eg-compare-friends");
        if(block)viewport.scrollTop+=block.getBoundingClientRect().top-y;
      }
    });
    window.addEventListener("hashchange",fromLink);
    if(!fromLink())render();
    window.egResearch.scan();
  }
  window.egCuts={start,afterRender,compare,later:laterButton,banner,reset(){filter="all";}};
})();
