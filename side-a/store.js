(() => {
  "use strict";
  const h = v=>escapeHtml(v);
  const grades = {mint:"Mint", nearMint:"NM", vgPlus:"VG+", vg:"VG"};
  const offline = () => typeof navigator!=="undefined" && navigator.onLine===false;
  const account = () => state.authUser?.id && state.authToken && !state.authToken.startsWith("local_") ? String(state.authUser.id) : "";
  const read = key=>{try{return JSON.parse(localStorage.getItem(key));}catch{return null;}};
  const save = (key,value)=>{try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}};
  const stamp = ms => ms ? new Date(ms).toLocaleString(undefined,{month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit"}) : "Unknown";
  let session;
  function syncContext(s=shopping()) {
    const id=account(), key="eg-wants-sync/"+s.key+"/"+id;
    if(session?.key===key && session.s===s)return session;
    const old = read(key) || {};
    return session={id,key,s,enabled:!!old.enabled && !!id,last:old.last || 0,dirty:new Set(old.dirty || []),notice:"",busy:false};
  }
  function saveSync(c){
    const {enabled,last,dirty}=c;
    if(!save(c.key,{enabled,last,dirty:[...dirty]}))c.notice="Device storage full. Pending edits are only in memory.";
  }
  function edited(s,wants){
    if (shopping()!==s) return;
    const c=syncContext(s);
    if (!c.enabled || c.applying) return;
    for(const [key,value] of wants)if(s.wants.get(key)!==value)c.dirty.add(key);
    for(const key of s.wants.keys())if(!wants.has(key))c.dirty.add(key);
    saveSync(c);
    clearTimeout(c.timer); c.timer=setTimeout(()=>sync(c),650);
  }
  // Restoring an older backup is a local action. Do not allow either the
  // restored wants or stale pending edits to overwrite a cloud account.
  function pauseForRecovery(){
    const c=syncContext();
    clearTimeout(c.timer);
    c.enabled=false; c.dirty.clear(); c.last=0; c.notice="";
    try { localStorage.removeItem(c.key); } catch {}
    session=undefined;
  }
  function syncStatus(c){
    if(c.notice)return c.notice;
    if(!c.enabled)return "Saved only on this device";
    if(c.dirty.size)return c.dirty.size+" pending";
    return c.last?"Synced "+stamp(c.last):"Waiting to sync";
  }
  function controls(){
    const c=syncContext();
    return `<div class="eg-want-cloud">
      <span role="status" id="eg-sync-status">${h(syncStatus(c))}</span>
      <button type="button" id="eg-enable-wants">${c.enabled?"Stop device sync":c.id?"Sync private wants":"Sign in to sync"}</button>
      ${c.enabled?'<button type="button" id="eg-refresh-wants">Sync now</button>':""}
      </div>`;
  }
  const syncStatusText=c=>{
    const status=document.getElementById("eg-sync-status");
    if(status && c===session) status.textContent=syncStatus(c);
  };
  async function sync(c){
    if(c!==syncContext() || !c.enabled || c.busy) return;
    if(offline()) {c.notice="Offline · Changes saved on this device";syncStatusText(c);return;}
    const {s}=c;
    const sent=new Map([...c.dirty].map(k=>[k,s.wants.get(k)]));
    const changes=[...sent].map(([key,value])=>value || {key,remove:true});
    c.busy=true; c.notice="Syncing…"; c.tried=Date.now();syncStatusText(c);
    try{
      const res=await fetch("/.netlify/functions/wants",{
        method:changes.length?"POST":"GET",cache:"no-store",
        headers:{"Content-Type":"application/json",Authorization:"Bearer "+state.authToken,"X-Account":c.id},
        body:changes.length?JSON.stringify({changes,initial:!c.last}):undefined
      });
      const result=await res.json();
      if(c!==syncContext() || !c.enabled)return;
      if(!res.ok || !Array.isArray(result.items)) throw Error(result.error || "Couldn’t sync wants.");
      const remaining=new Set([...c.dirty].filter(k=>!sent.has(k)||sent.get(k)!==s.wants.get(k)));
      const merged=new Map(result.items.map(item=>[item.key,item]));
      for (const k of remaining) s.wants.has(k)?merged.set(k,s.wants.get(k)):merged.delete(k);
      c.applying=true;
      if (!saveShopping(s,s.recent,merged))throw Error("Too little space to sync on this device.");
      c.dirty=remaining;c.last=Date.now();c.notice="";
      saveSync(c);
      if (remaining.size) c.timer=setTimeout(()=>sync(c),650);
      if (state.activeTab==="crate" && s.wantedTab && !document.activeElement?.closest?.("input,select,textarea")) render();
    } catch(e){
      c.notice=e.message || "Couldn’t sync. Check your connection and try again.";
    } finally { c.busy=false;c.applying=false;syncStatusText(c); }
  }
  function toggleSync(c){
    if(!c.id){openAuthModal("signin");return;}
    if(c.enabled){
      if(!confirm("Stop syncing this device? Your local and online copies will be kept."))return;
      c.enabled=false;c.notice=""; c.dirty.clear();c.last=0;
    } else {
      if(!confirm("Merge wants, price limits and minimum grades with your private Endgroove account? Existing online entries win on the first merge. Each additional device has its own sync switch."))return;
      c.enabled=true;c.dirty=new Set(c.s.wants.keys());
    }
    saveSync(c);render();if(c.enabled)void sync(c);
  }
  function rules(a){
    const exact=a.key.startsWith("r:")&&!a.pressingUnconfirmed;
    return `<label>Edition<select data-want-edition="${h(a.key)}">
      <option value="any">Any pressing</option>
      ${exact?`<option value="exact" ${a.any?"":"selected"}>This pressing</option>`:""}
      </select></label>
      <label>Min. grade<select data-want-grade="${h(a.key)}">
        <option value="">Any grade</option>
        ${Object.entries(grades).map(([k,v])=>`<option value="${k}" ${a.minimum===k?"selected":""}>${v}</option>`).join("")}
      </select></label>`;
  }
  function update(key,change){
    const s=shopping(), item=s.wants.get(key);
    if(!item) return;
    const next=new Map(s.wants);
    next.set(key,{...item,...change});
    if(saveShopping(s,s.recent,next))showToast("Wantlist updated");
  }
  function verdict(item,ask,max,grade){
    if(!item)return "";
    if(max && ask && ask>max)return "Above your limit";
    const ranked=Object.keys(grades);
    if(grades[item.minimum]){
      if(!grades[grade])return "Check vinyl grade · "+grades[item.minimum]+" or better";
      if(ranked.indexOf(grade)>ranked.indexOf(item.minimum))return "Below your minimum grade";
    }
    if(max&&!ask)return "Enter price to check your limit";
    return "Matches your wantlist";
  }
  function decision(a,item,ask,max,discogs){
    const s=shopping(), note=verdict(item,ask,max,s.grade);
    const lines=[];
    if(offline())lines.push("Offline · Price evidence unavailable");
    if(discogs && !offline()){
      const history=discogs.salesHistory;
      const sale=Array.isArray(history?.sales)?history.sales.at(-1):null;
      if(sale?.date && positivePrice(sale.price) && (!history.currency || history.currency==="USD")){
        lines.push("Last Discogs sale · "+sale.date+" · USD "+usd(Number(sale.price))+" · "+(sale.condition || "Grade unavailable"));
      }
      const checked=state.albumPricesCache[a.id]?.checkedAt;
      if(checked) {
        lines.push("Discogs · Checked "+stamp(checked));
        // Schedule from the response as well as the initial render. A slow
        // request might still be in flight when the controls are bound.
        if (state.activeTab==="story" && s.store && !s.details) {
          clearTimeout(s.priceExpiry);
          const when=Number(checked)+300001-Date.now();
          if (when>0 && when<=300001) s.priceExpiry=setTimeout(()=>{
            const target=document.getElementById("store-comparison");
            if (target && s===shopping() && state.selectedAlbumId===a.id)
              target.innerHTML=storeComparison(a);
          },when);
        }
      }
      if(!sale?.date && history?.lastSoldDate) lines.push("Last sale recorded · "+history.lastSoldDate);
      if(discogs.lowestPrice)lines.push("Lowest asking price · "+(discogs.currency?discogs.currency+" ":"")+discogs.lowestPrice);
    }
    return (note?`<p class="eg-verdict">${h(note)}</p>`:"")+lines.map(line=>"<p>"+h(line)+"</p>").join("");
  }
  function confidence(a){
    const guess=scanGuess(a)||!shelfIdentity(a).release;
    return `<button type="button" class="eg-store-proof" id="eg-store-proof">${guess?"Pressing unconfirmed · Compare clues":"Discogs #"+h(shelfIdentity(a).release)+" · Check pressing"} ↗</button>`;
  }
  function buyButton(a){
    const done=shopping().lastBuy===a.id;
    return '<button type="button" id="store-bought" '+(done?"disabled":"")+'>'+(done?"Bought ✓":"Bought")+'</button>';
  }
  function buy(a){
    const s=shopping();
    if(!a||s.lastBuy===a.id)return;
    if (s.price&&!positivePrice(s.price)){showToast("Check the asking price first.");return;}
    const wanted=wantedStatus(a)?.item;
    let bought=a;
    if(scanGuess(a) && state.crateIds.includes(a.id)){
      if(!confirm("This scan resembles a record you already own. Save a separate unverified copy? You can check the exact pressing before syncing it.")) return;
      bought={...a,id:"pending-"+crypto.randomUUID(),pressingUnconfirmed:true};
    }
    if(!window.egCopies.bought(bought,s.price,s.grade))return;
    s.lastBuy=a.id;
    if(wanted && confirm("Remove the matching want for "+wanted.title+"? Other editions will stay on your list.")){
      const next=new Map(s.wants);next.delete(wanted.key);
      saveShopping(s,s.recent,next);
    }
    render();
    showToast(bought.pressingUnconfirmed?"Saved · Verify pressing before sync":"Purchase saved");
  }
  // The offline view searches only this device. Photos are queued explicitly,
  // and each one requires a separate Identify action after reconnecting.
  const photoKey=()=>shopping().key+"/queued";
  function queued(){
    const rows=read(photoKey());
    return Array.isArray(rows)?rows.filter(row=>/^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(row?.photo)):[];
  }
  async function addPhoto(file){
    if(!file)return;
    const key=photoKey();
    try {
      const img=await createImageBitmap(file);
      const canvas=document.createElement("canvas");
      const factor=Math.min(1,960/Math.max(img.width,img.height));
      canvas.width=img.width*factor; canvas.height=img.height*factor;
      canvas.getContext("2d").drawImage(img,0,0,canvas.width,canvas.height);
      img.close();
      if(key!==photoKey())return;
      const rows=[...queued(),{photo:canvas.toDataURL("image/jpeg",0.8),saved:Date.now()}];
      if(!save(key,rows))return showToast("Device storage full. Keep your photo in your camera roll.");
      render();showToast("Queued for identification");
    }catch{showToast("Choose a photo this device can open.");}
  }
  function localSearch(query){
    const text=String(query).trim().toLowerCase();
    if(!text)return "";
    const matches=[], inspect=(a,kind)=>{
      if(a && [a.artist,a.title,a.catalogNo||a.catno,a.label,a.year].join(" ").toLowerCase().includes(text)){
        const meta=[a.year,a.catalogNo||a.catno,positivePrice(a.max)?"Up to "+usd(Number(a.max)):"",grades[a.minimum]].filter(Boolean);
        matches.push(`<li><b>${kind} · ${h(a.title)}</b> · ${h(a.artist)}<br>${h(meta.join(" · "))}</li>`);
      }
    };
    for(const a of shopping().wants.values())inspect(a,"Wanted");
    for(const id of state.crateIds)inspect(ALBUMS[id],"Owned");
    return matches.slice(0,30).join("") || "<li>No local match</li>";
  }
  function setupOffline(){
    const area=document.querySelector(".sa-lookup");
    if(!area || area.querySelector(".eg-offline"))return;
    const s=shopping(), records=queued();
    if(!records.length && !s.store && !offline())return;
    const local=read(shelfStorageKey(state.username));
    const panel=document.createElement("details");
    panel.className="eg-offline";
    panel.open=offline() || !!records.length;
    panel.innerHTML=`<summary>${offline()?"Offline · Check your shelf":"Offline tools"}${records.length?" · "+records.length+" saved photos":""}</summary>
      <p>Device copy · Shelf saved ${h(stamp(local?.updatedAt))} · Wants ${h(syncStatus(syncContext()))}</p>
      <input type="search" placeholder="Search local shelf and wants" aria-label="Search local shelf and wants">
      <ul aria-live="polite"></ul>
      <label>Queue a photo for later<input type="file" accept="image/*" capture="environment"></label>
      ${records.map((r,i)=>`<div><img width="52" height="52" alt="Saved scan ${i+1}" src="${r.photo}"><span>${h(stamp(r.saved))}</span>
        <button type="button" data-identify="${i}" ${offline()?"disabled":""}>Identify</button>
        <button type="button" data-forget="${i}">Remove</button></div>`).join("")}
      ${records.length?"<p>Photos stay on this device until removed. Identify sends the selected photo for recognition.</p>":""}`;
    area.prepend(panel);
    panel.querySelector('[type="search"]').oninput=e=>{panel.querySelector("ul").innerHTML=localSearch(e.target.value);};
    panel.querySelector('[type="file"]').onchange=e=>void addPhoto(e.target.files?.[0]);
    panel.onclick=e=>{
      if(s!==shopping())return;
      const {identify,forget}=e.target.dataset;
      if(identify!==undefined && records[identify] && !offline()){
        stopLiveCamera(true);
        state.scanMode="cover";
        state.customPhotoUrl=records[identify].photo;
        state.customPhotoBase64=state.customPhotoUrl.split(",")[1];
        triggerScan("cover");
      }
      if(forget!==undefined && confirm("Remove this saved scan?")){
        records.splice(Number(forget),1);
        save(photoKey(),records);render();
      }
    };
  }
  function bind(current){
    const c=syncContext(), s=shopping();
    if(c.enabled && (!c.tried || (state.activeTab==="crate" && s.wantedTab && Date.now()-c.tried>60000)))void sync(c);
    const click=(id,fn)=>document.getElementById(id)?.addEventListener("click",fn);
    const comparison=document.getElementById("store-comparison");
    if (comparison && current) {
      comparison.addEventListener("click",e=>{
        if(e.target.closest?.("[data-eg-price-refresh]")) loadAlbumPrices(current.id,{force:true});
      });
    }
    click("store-bought",()=>buy(current));
    click("eg-store-proof",()=>{if(current)window.egEditions?.show(current);});
    click("eg-enable-wants",()=>toggleSync(c));
    click("eg-refresh-wants",()=>sync(c));
    document.querySelectorAll("[data-want-edition]").forEach(el=>el.onchange=()=>update(el.dataset.wantEdition,{any:el.value==="any"}));
    document.querySelectorAll("[data-want-grade]").forEach(el=>el.onchange=()=>update(el.dataset.wantGrade,{minimum:el.value}));
    if(state.activeTab==="scan")setupOffline();
  }
  window.addEventListener("online",()=>{
    const c=syncContext();if(c.enabled)void sync(c);
    if(state.activeTab==="scan"||shopping().store)render();
  });
  window.addEventListener("offline",()=>{if(state.activeTab==="scan"||shopping().store)render();});
  window.egStore={pauseForRecovery,bind,controls,rules,edited,decision,confidence,buyButton,offline};
})();
